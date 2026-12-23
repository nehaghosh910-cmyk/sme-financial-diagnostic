import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const URL=Deno.env.get("SUPABASE_URL")!;
const ANON=Deno.env.get("SUPABASE_ANON_KEY")!;
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return reply({error:"Method not allowed"},405);
 const authorization=req.headers.get("Authorization");if(!authorization)return reply({error:"Sign-in required"},401);
 const db=createClient(URL,ANON,{global:{headers:{Authorization:authorization}}});
 const {data:auth,error:authError}=await db.auth.getUser();if(authError||!auth.user)return reply({error:"Invalid session"},401);
 try{
  const body=await req.json();
  if(body.action==="list"){
   const clientId=String(body.client_id??"");if(!clientId)return reply({error:"client_id is required"},400);
   const {data:requests,error}=await db.from("approval_requests")
    .select("id,organisation_id,client_id,bill_id,policy_id,status,requested_amount,policy_snapshot,requested_by,assigned_to,requested_at,due_at,completed_at")
    .eq("client_id",clientId).order("requested_at",{ascending:false}).limit(100);
   if(error)return reply({error:"Could not load approval requests"},403);
   const ids=(requests??[]).map(x=>x.id);
   let decisions=[];
   if(ids.length){const result=await db.from("approval_decisions").select("id,approval_request_id,approver_id,decision,comments,decided_at").in("approval_request_id",ids).order("decided_at",{ascending:true});if(result.error)return reply({error:"Could not load approval history"},403);decisions=result.data??[];}
   // Load recent bills for this client, not only bills already attached to requests.
   // This keeps unsubmitted draft bills available in the approval dropdown.
   const billResult=await db.from("bills").select("id,bill_number,bill_date,currency,total_amount,status,vendor_id")
    .eq("client_id",clientId).order("created_at",{ascending:false}).limit(100);
   if(billResult.error)return reply({error:"Could not load bill summaries"},403);
   const bills=billResult.data??[];
   return reply({requests:requests??[],decisions,bills});
  }
  if(body.action==="submit"){
   const billId=String(body.bill_id??"");if(!billId)return reply({error:"bill_id is required"},400);
   const {data,error}=await db.rpc("create_ap_approval_request",{p_bill_id:billId});
   if(error)return reply({error:error.message},403);
   return reply({result:data});
  }
  if(body.action==="decide"){
   const requestId=String(body.request_id??""),decision=String(body.decision??"");
   if(!requestId||!["approved","rejected","returned"].includes(decision))return reply({error:"request_id and a valid decision are required"},400);
   const comments=typeof body.comments==="string"?body.comments.slice(0,2000):null;
   const {data,error}=await db.rpc("record_ap_approval_decision",{p_request_id:requestId,p_decision:decision,p_comments:comments});
   if(error)return reply({error:error.message},403);
   return reply({result:data});
  }
  return reply({error:"action must be list, submit or decide"},400);
 }catch(error){console.error("ap-approval-workflow",error);return reply({error:error instanceof Error?error.message:"Approval request failed"},400);}
});
