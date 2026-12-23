import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getDocument } from "https://esm.sh/pdfjs-dist@4.10.38/legacy/build/pdf.mjs";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const cors = { "Access-Control-Allow-Origin":"*", "Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods":"POST, OPTIONS" };
const respond = (body:unknown,status=200) => new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
const clean = (s:string) => s.replace(/\s+/g," ").trim();
const find = (text:string, patterns:RegExp[]) => { for (const p of patterns) { const m=text.match(p); if(m?.[1]) return clean(m[1]); } return null; };
const amount = (s:string|null) => { if(!s) return null; const v=Number(s.replace(/,/g,"")); return Number.isFinite(v)?v:null; };

function extractFields(text:string) {
 const invoiceNumber=find(text,[/(?:invoice|bill)\s*(?:no\.?|number|#)\s*[:\-]?\s*([A-Z0-9][A-Z0-9\/._-]{1,40})/i,/(?:tax\s*invoice)\s*[:#\-]?\s*([A-Z0-9\/._-]{2,40})/i]);
 const invoiceDate=find(text,[/(?:invoice|bill)\s*date\s*[:\-]?\s*([0-9]{1,2}[\/.-][0-9]{1,2}[\/.-][0-9]{2,4})/i,/(?:date)\s*[:\-]\s*([0-9]{1,2}[\/.-][0-9]{1,2}[\/.-][0-9]{2,4})/i]);
 const dueDate=find(text,[/(?:due\s*date|payment\s*due)\s*[:\-]?\s*([0-9]{1,2}[\/.-][0-9]{1,2}[\/.-][0-9]{2,4})/i]);
 const currency=find(text,[/\b(INR|USD|EUR|GBP|AUD|CAD)\b/i]);
 const totalRaw=find(text,[/(?:grand\s*total|total\s*amount|amount\s*due|net\s*payable|invoice\s*total)\s*[:\-]?\s*(?:₹|INR|Rs\.?)?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i]);
 const subtotalRaw=find(text,[/(?:sub\s*total|taxable\s*value)\s*[:\-]?\s*(?:₹|INR|Rs\.?)?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i]);
 const taxRaw=find(text,[/(?:total\s*tax|tax\s*amount|GST\s*amount)\s*[:\-]?\s*(?:₹|INR|Rs\.?)?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i]);
 const gstin=find(text,[/\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/]);
 const vendor=find(text,[/(?:supplier|vendor|sold\s*by)\s*[:\-]\s*([A-Z0-9 &.,'-]{3,100})/i]);
 return {
  invoice_number:invoiceNumber, invoice_date:invoiceDate, due_date:dueDate,
  currency:currency?.toUpperCase()??(text.includes("₹")||/\bRs\.?\b/i.test(text)?"INR":null),
  total_amount:amount(totalRaw), subtotal:amount(subtotalRaw), tax_amount:amount(taxRaw),
  supplier_name:vendor, supplier_gstin:gstin,
  line_items:[],
  extraction_notes:["Rule-based extraction only. Review every field against the original invoice.","Line-item extraction is not enabled in this release."]
 };
}

Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS") return new Response("ok",{headers:cors});
 if(req.method!=="POST") return respond({error:"Method not allowed"},405);
 const authorization=req.headers.get("Authorization");
 if(!authorization) return respond({error:"Sign-in required"},401);
 const db=createClient(SUPABASE_URL,SUPABASE_ANON_KEY,{global:{headers:{Authorization:authorization}}});
 const {data:auth,error:authError}=await db.auth.getUser();
 if(authError||!auth.user) return respond({error:"Invalid session"},401);
 try {
  const body=await req.json();
  const documentId=String(body.document_id??"");
  if(!documentId) return respond({error:"document_id is required"},400);
  const {data:doc,error:docError}=await db.from("documents")
   .select("id,organisation_id,client_id,storage_path,mime_type,processing_status,original_filename")
   .eq("id",documentId).single();
  if(docError||!doc) return respond({error:"Document not found or access denied"},404);
  if(!["application/pdf"].includes((doc.mime_type??"").toLowerCase())) {
   await db.from("documents").update({processing_status:"ocr_required"}).eq("id",documentId);
   return respond({status:"ocr_required",document_id:documentId,message:"This file is an image or unsupported document format. OCR provider integration is required; no fields were guessed."},202);
  }
  await db.from("documents").update({processing_status:"processing"}).eq("id",documentId);
  const {data:file,error:downloadError}=await db.storage.from("ap-invoices").download(doc.storage_path);
  if(downloadError||!file) throw downloadError??new Error("Private invoice download failed");
  const bytes=new Uint8Array(await file.arrayBuffer());
  const pdf=await getDocument({data:bytes,disableWorker:true,useSystemFonts:true,isEvalSupported:false}).promise;
  let text="";
  const pageEvidence:any[]=[];
  for(let pageNo=1;pageNo<=pdf.numPages;pageNo++){
   const page=await pdf.getPage(pageNo);
   const content=await page.getTextContent();
   const pageText=content.items.map((item:any)=>typeof item.str==="string"?item.str:"").join(" ");
   text+="\n"+pageText;
   pageEvidence.push({page:pageNo,text:clean(pageText).slice(0,1200)});
  }
  if(clean(text).length<30){
   await db.from("documents").update({processing_status:"ocr_required"}).eq("id",documentId);
   await db.from("invoice_extractions").update({status:"pending_review",extracted_data:{},field_confidence:{},source_evidence:{reason:"No selectable text found; OCR required."}})
    .eq("document_id",documentId).eq("status","queued");
   return respond({status:"ocr_required",document_id:documentId,message:"No selectable PDF text was found. This is likely a scanned PDF; OCR integration is required."},202);
  }
  const extracted=extractFields(text);
  const confidence:any={};
  for(const [key,value] of Object.entries(extracted)) confidence[key]=value===null?0:(key==="line_items"?0:0.55);
  const evidence={method:"pdf_text_layer_plus_rules_v1",pages:pageEvidence,document_name:doc.original_filename,warning:"Rule-based extraction; verify all values manually."};
  const {data:previous}=await db.from("invoice_extractions").select("extraction_version").eq("document_id",documentId).order("extraction_version",{ascending:false}).limit(1).maybeSingle();
  const version=(previous?.extraction_version??0)+1;
  const {data:record,error:insertError}=await db.from("invoice_extractions").insert({
   organisation_id:doc.organisation_id,client_id:doc.client_id,document_id:documentId,
   extraction_version:version,status:"pending_review",extracted_data:extracted,
   field_confidence:confidence,source_evidence:evidence,model_name:"pdfjs-rule-extractor-v1"
  }).select("id,extraction_version,status,extracted_data,field_confidence,source_evidence,created_at").single();
  if(insertError) throw insertError;
  const {error:updateError}=await db.from("documents").update({processing_status:"pending_review"}).eq("id",documentId);
  if(updateError) throw updateError;
  return respond({status:"pending_review",document_id:documentId,extraction:record,message:"Selectable PDF text extracted. Fields are unverified suggestions; no bill, approval, or journal entry was created."},201);
 } catch(error) {
  console.error("ap-invoice-extract",error);
  return respond({error:error instanceof Error?error.message:"Extraction failed"},400);
 }
});
