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
  if(body.action==="list_policies"){
   const clientId=String(body.client_id??"");if(!clientId)return reply({error:"client_id is required"},400);
   const {data:policies,error}=await db.from("approval_policies").select("id,policy_name,policy_version,currency,minimum_amount,maximum_amount,required_approvals,active,rules").eq("client_id",clientId).order("policy_name").order("policy_version",{ascending:false});
   if(error)return reply({error:"Could not load approval policies"},403);
   return reply({policies:policies??[]});
  }
  if(body.action==="create_policy"){
   const clientId=String(body.client_id??""),policyName=String(body.policy_name??"").trim(),currency=String(body.currency??"INR").trim().toUpperCase();
   const minimum=Number(body.minimum_amount??0),maximum=body.maximum_amount===null||body.maximum_amount===""?null:Number(body.maximum_amount),required=Number(body.required_approvals??1);
   if(!clientId||!policyName||policyName.length>120||! /^[A-Z]{3}$/.test(currency)||!Number.isFinite(minimum)||minimum<0|| (maximum!==null&&(!Number.isFinite(maximum)||maximum<minimum)) ||!Number.isInteger(required)||required<1||required>10)return reply({error:"Provide a policy name, ISO currency code, valid amount band and one to ten required approvals."},400);
   const {data:client,error:clientError}=await db.from("clients").select("id,organisation_id").eq("id",clientId).single();
   if(clientError||!client)return reply({error:"Business workspace not found or access denied"},404);
   const {data:membership}=await db.from("memberships").select("role").eq("organisation_id",client.organisation_id).eq("user_id",auth.user.id).maybeSingle();
   if(membership?.role!=="owner")return reply({error:"Only an organisation owner can configure approval policies"},403);
   let assignee=null;
   if(body.approver_user_id){assignee=String(body.approver_user_id);const {data:approver}=await db.from("memberships").select("user_id").eq("organisation_id",client.organisation_id).eq("user_id",assignee).maybeSingle();if(!approver)return reply({error:"Assigned approver must belong to this organisation"},400);}
   const {data:versions,error:versionError}=await db.from("approval_policies").select("policy_version").eq("client_id",clientId).eq("policy_name",policyName).order("policy_version",{ascending:false}).limit(1);
   if(versionError)return reply({error:"Could not determine policy version"},403);
   const nextVersion=(versions?.[0]?.policy_version??0)+1;
   const {data:policy,error:insertError}=await db.from("approval_policies").insert({
    organisation_id:client.organisation_id,client_id:clientId,policy_name:policyName,policy_version:nextVersion,
    currency,minimum_amount:minimum,maximum_amount:maximum,required_approvals:required,active:true,
    rules:{...(assignee?{approver_user_id:assignee}:{}),allow_requester_approval:body.allow_requester_approval===true}
   }).select("id,policy_name,policy_version,currency,minimum_amount,maximum_amount,required_approvals,active,rules").single();
   if(insertError||!policy)return reply({error:"Could not save approval policy"},403);
   return reply({policy});
  }
  if(body.action==="list"){
   const clientId=String(body.client_id??"");if(!clientId)return reply({error:"client_id is required"},400);
   const {data:requests,error}=await db.from("approval_requests")
    .select("id,organisation_id,client_id,bill_id,policy_id,status,requested_amount,policy_snapshot,requested_by,assigned_to,requested_at,due_at,completed_at")
    .eq("client_id",clientId).order("requested_at",{ascending:false}).limit(100);
   if(error)return reply({error:"Could not load approval requests"},403);
   const ids=(requests??[]).map(x=>x.id);
   let decisions=[];
   if(ids.length){const result=await db.from("approval_decisions").select("id,approval_request_id,approver_id,decision,comments,decided_at").in("approval_request_id",ids).order("decided_at",{ascending:true});if(result.error)return reply({error:"Could not load approval history"},403);decisions=result.data??[];}
   const billIds=[...new Set((requests??[]).map(x=>x.bill_id))];
   let bills=[];
   if(billIds.length){const result=await db.from("bills").select("id,bill_number,bill_date,currency,total_amount,status,vendor_id").in("id",billIds);if(result.error)return reply({error:"Could not load bill summaries"},403);bills=result.data??[];}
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
