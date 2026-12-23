import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const URL = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const cors = { "Access-Control-Allow-Origin":"*", "Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods":"POST, OPTIONS" };
const json = (body:unknown,status=200) => new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
const norm = (s:string) => s.toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
const n = (v:unknown) => Number(v ?? 0);

Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS") return new Response("ok",{headers:cors});
 if(req.method!=="POST") return json({error:"Method not allowed"},405);
 const authHeader=req.headers.get("Authorization");
 if(!authHeader) return json({error:"Sign-in required"},401);
 const db=createClient(URL,ANON,{global:{headers:{Authorization:authHeader}}});
 const {data:auth,error:authError}=await db.auth.getUser();
 if(authError||!auth.user) return json({error:"Invalid session"},401);
 try {
  const body=await req.json();
  const billId=String(body.bill_id??""), poId=String(body.purchase_order_id??"");
  if(!billId||!poId) return json({error:"bill_id and purchase_order_id are required"},400);
  const amountTolerance=Math.max(0,n(body.amount_tolerance??0.01));
  const quantityTolerance=Math.max(0,n(body.quantity_tolerance??0));
  const [{data:bill,error:billError},{data:po,error:poError}]=await Promise.all([
   db.from("bills").select("id,organisation_id,client_id,vendor_id,bill_number,currency,subtotal,tax_amount,total_amount").eq("id",billId).single(),
   db.from("purchase_orders").select("id,organisation_id,client_id,vendor_id,po_number,currency,status,total_amount").eq("id",poId).single()
  ]);
  if(billError||!bill) return json({error:"Bill not found or access denied"},404);
  if(poError||!po) return json({error:"Purchase order not found or access denied"},404);
  if(bill.client_id!==po.client_id||bill.organisation_id!==po.organisation_id) return json({error:"Bill and purchase order must belong to the same business"},409);
  const [{data:billLines,error:blError},{data:poLines,error:plError},{data:receipts,error:grError}]=await Promise.all([
   db.from("bill_lines").select("id,description,quantity,unit_price,tax_rate,line_total").eq("bill_id",billId),
   db.from("purchase_order_lines").select("id,line_number,item_code,description,quantity,unit_price,tax_rate,line_total").eq("purchase_order_id",poId).order("line_number"),
   db.from("goods_receipts").select("id,status,goods_receipt_lines(purchase_order_line_id,quantity_received)").eq("purchase_order_id",poId)
  ]);
  if(blError) throw blError; if(plError) throw plError; if(grError) throw grError;
  const variances:any[]=[];
  if(bill.vendor_id && po.vendor_id && bill.vendor_id!==po.vendor_id) variances.push({code:"VENDOR_MISMATCH",severity:"high",bill_vendor_id:bill.vendor_id,po_vendor_id:po.vendor_id});
  if(bill.currency!==po.currency) variances.push({code:"CURRENCY_MISMATCH",severity:"high",bill_currency:bill.currency,po_currency:po.currency});
  if(!billLines?.length||!poLines?.length) variances.push({code:"MISSING_LINE_DATA",severity:"high",bill_line_count:billLines?.length??0,po_line_count:poLines?.length??0});
  const used=new Set<string>();
  for(const line of billLines??[]){
   const candidates=(poLines??[]).filter(p=>norm(p.description)===norm(line.description));
   if(candidates.length!==1){variances.push({code:candidates.length?"AMBIGUOUS_PO_LINE":"NO_PO_LINE_MATCH",severity:"high",bill_line_id:line.id,description:line.description,candidate_count:candidates.length});continue;}
   const poLine=candidates[0]; used.add(poLine.id);
   const qDelta=n(line.quantity)-n(poLine.quantity), priceDelta=n(line.unit_price)-n(poLine.unit_price), totalDelta=n(line.line_total)-n(poLine.line_total), taxDelta=n(line.tax_rate)-n(poLine.tax_rate);
   if(Math.abs(qDelta)>quantityTolerance) variances.push({code:"QUANTITY_VARIANCE",severity:"medium",bill_line_id:line.id,po_line_id:poLine.id,variance:qDelta});
   if(Math.abs(priceDelta)>amountTolerance) variances.push({code:"UNIT_PRICE_VARIANCE",severity:"medium",bill_line_id:line.id,po_line_id:poLine.id,variance:priceDelta});
   if(Math.abs(totalDelta)>amountTolerance) variances.push({code:"LINE_TOTAL_VARIANCE",severity:"medium",bill_line_id:line.id,po_line_id:poLine.id,variance:totalDelta});
   if(Math.abs(taxDelta)>0.0001) variances.push({code:"TAX_RATE_VARIANCE",severity:"medium",bill_line_id:line.id,po_line_id:poLine.id,variance:taxDelta});
  }
  for(const p of poLines??[]) if(!used.has(p.id)) variances.push({code:"PO_LINE_NOT_IN_INVOICE",severity:"medium",po_line_id:p.id,description:p.description});
  const totalDelta=n(bill.total_amount)-n(po.total_amount);
  if(Math.abs(totalDelta)>amountTolerance) variances.push({code:"DOCUMENT_TOTAL_VARIANCE",severity:"medium",bill_total:n(bill.total_amount),po_total:n(po.total_amount),variance:totalDelta});
  const activeReceipts=(receipts??[]).filter((r:any)=>r.status==="received");
  let receiptCheck:any={mode:activeReceipts.length?"three_way":"two_way",receipt_count:activeReceipts.length,checked:false};
  if(activeReceipts.length){
   const received=new Map<string,number>();
   for(const receipt of activeReceipts) for(const line of (receipt.goods_receipt_lines??[])) received.set(line.purchase_order_line_id,(received.get(line.purchase_order_line_id)??0)+n(line.quantity_received));
   for(const line of billLines??[]){
    const candidate=(poLines??[]).find(p=>norm(p.description)===norm(line.description));
    if(candidate){const qty=received.get(candidate.id)??0;if(qty+quantityTolerance<n(line.quantity)) variances.push({code:"GOODS_RECEIPT_SHORTFALL",severity:"high",bill_line_id:line.id,po_line_id:candidate.id,invoiced_quantity:n(line.quantity),received_quantity:qty});}
   }
   receiptCheck={...receiptCheck,checked:true};
  }
  const status=variances.length?"variance":"matched";
  const summary={bill_number:bill.bill_number,po_number:po.po_number,mode:receiptCheck.mode,receipt_check:receiptCheck,amount_tolerance:amountTolerance,quantity_tolerance:quantityTolerance,variances,checked_at:new Date().toISOString(),checked_by:auth.user.id};
  const {data:match,error:matchError}=await db.from("bill_po_matches").upsert({
   organisation_id:bill.organisation_id,client_id:bill.client_id,bill_id:billId,purchase_order_id:poId,
   match_status:status,match_summary:summary,evaluated_at:new Date().toISOString(),evaluated_by:auth.user.id
  },{onConflict:"bill_id,purchase_order_id"}).select().single();
  if(matchError) throw matchError;
  let exception=null;
  if(variances.length){
   const severity=variances.some(v=>v.severity==="high")?"high":"medium";
   const {data:existing,error:lookupError}=await db.from("exception_cases").select("id")
    .eq("bill_id",billId).eq("category","purchase_order_match").eq("status","open").limit(1).maybeSingle();
   if(lookupError) throw lookupError;
   if(existing){
    const {data:updated,error:updateError}=await db.from("exception_cases").update({
     reason_code:variances[0].code,severity,details:{match_id:match.id,variances,po_number:po.po_number,refreshed_at:new Date().toISOString()}
    }).eq("id",existing.id).select().single();
    if(updateError) throw updateError; exception=updated;
   } else {
    const {data:created,error:createError}=await db.from("exception_cases").insert({
     organisation_id:bill.organisation_id,client_id:bill.client_id,bill_id:billId,category:"purchase_order_match",
     reason_code:variances[0].code,severity,status:"open",details:{match_id:match.id,variances,po_number:po.po_number}
    }).select().single();
    if(createError) throw createError; exception=created;
   }
  }
  return json({match,exception,summary,message:variances.length?"Variances found; invoice requires human review.":"Two-way/three-way checks passed. This is a match result only; it does not approve or post the bill."},201);
 } catch(error) {
  console.error("ap-po-match",error);
  return json({error:error instanceof Error?error.message:"Matching failed"},400);
 }
});
