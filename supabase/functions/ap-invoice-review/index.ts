import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const URL=Deno.env.get("SUPABASE_URL")!;
const ANON=Deno.env.get("SUPABASE_ANON_KEY")!;
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
const allowedFields=["invoice_number","invoice_date","due_date","currency","total_amount","subtotal","tax_amount","supplier_name","supplier_gstin","line_items","extraction_notes"];

Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS") return new Response("ok",{headers:cors});
 if(req.method!=="POST") return reply({error:"Method not allowed"},405);
 const authorization=req.headers.get("Authorization");
 if(!authorization) return reply({error:"Sign-in required"},401);
 const db=createClient(URL,ANON,{global:{headers:{Authorization:authorization}}});
 const {data:auth,error:authError}=await db.auth.getUser();
 if(authError||!auth.user) return reply({error:"Invalid session"},401);
 try{
  const body=await req.json();
  if(body.action==="load"){
   const documentId=String(body.document_id??"");
   if(!documentId) return reply({error:"document_id is required"},400);
   const {data:doc,error:docError}=await db.from("documents")
    .select("id,organisation_id,client_id,storage_path,original_filename,mime_type,processing_status,created_at")
    .eq("id",documentId).single();
   if(docError||!doc) return reply({error:"Document not found or access denied"},404);
   const {data:extraction,error:extractError}=await db.from("invoice_extractions")
    .select("id,extraction_version,status,extracted_data,field_confidence,source_evidence,created_at,reviewed_at,reviewed_by")
    .eq("document_id",documentId).order("extraction_version",{ascending:false}).limit(1).maybeSingle();
   if(extractError||!extraction) return reply({error:"No extraction record is available"},404);
   const {data:signed,error:signedError}=await db.storage.from("ap-invoices").createSignedUrl(doc.storage_path,300);
   if(signedError||!signed) return reply({error:"Could not create authorised document preview"},403);
   return reply({document:doc,extraction,preview_url:signed.signedUrl,preview_expires_in_seconds:300});
  }
  if(body.action==="save"){
   const extractionId=String(body.extraction_id??"");
   const values=body.extracted_data;
   if(!extractionId||!values||typeof values!=="object"||Array.isArray(values)) return reply({error:"extraction_id and extracted_data object are required"},400);
   const cleaned:Record<string,unknown>={};
   for(const key of allowedFields) if(Object.prototype.hasOwnProperty.call(values,key)) cleaned[key]=values[key];
   if(!Object.keys(cleaned).length) return reply({error:"No recognised invoice fields were supplied"},400);
   if(cleaned.total_amount!==null && cleaned.total_amount!==undefined && (typeof cleaned.total_amount!=="number"||!Number.isFinite(cleaned.total_amount))) return reply({error:"total_amount must be a valid number or null"},400);
   if(cleaned.subtotal!==null && cleaned.subtotal!==undefined && (typeof cleaned.subtotal!=="number"||!Number.isFinite(cleaned.subtotal))) return reply({error:"subtotal must be a valid number or null"},400);
   if(cleaned.tax_amount!==null && cleaned.tax_amount!==undefined && (typeof cleaned.tax_amount!=="number"||!Number.isFinite(cleaned.tax_amount))) return reply({error:"tax_amount must be a valid number or null"},400);
   const {data:existing,error:existingError}=await db.from("invoice_extractions")
    .select("id,document_id,extraction_version,organisation_id,client_id,field_confidence,source_evidence,model_name").eq("id",extractionId).single();
   if(existingError||!existing) return reply({error:"Extraction not found or access denied"},404);
   const reviewedAt=new Date().toISOString();
   const {data:saved,error:saveError}=await db.from("invoice_extractions").insert({
    organisation_id:existing.organisation_id,client_id:existing.client_id,document_id:existing.document_id,
    extraction_version:existing.extraction_version+1,status:"accepted",extracted_data:cleaned,
    field_confidence:existing.field_confidence??{},
    source_evidence:{...(existing.source_evidence??{}),human_review:{based_on_extraction_id:existing.id,original_extraction_version:existing.extraction_version,reviewer_id:auth.user.id,reviewed_at:reviewedAt}},
    model_name:"human_review"
   }).select("id,document_id,extraction_version,status,extracted_data,reviewed_by,reviewed_at").single();
   if(saved&&!saveError){
    await db.from("invoice_extractions").update({reviewed_by:auth.user.id,reviewed_at:reviewedAt}).eq("id",saved.id);
    saved.reviewed_by=auth.user.id;saved.reviewed_at=reviewedAt;
   }
   if(saveError||!saved) return reply({error:"Could not save review; check access and try again"},403);
   await db.from("documents").update({processing_status:"reviewed"}).eq("id",existing.document_id);
   return reply({status:"accepted",review:saved,message:"Human review saved. This does not approve the invoice or create/post an accounting entry."});
  }
  return reply({error:"action must be load or save"},400);
 }catch(error){
  console.error("ap-invoice-review",error);
  return reply({error:error instanceof Error?error.message:"Review request failed"},400);
 }
});
