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
   let query=db.from("exception_cases").select("id,category,reason_code,severity,status,details,assigned_to,due_at,created_at,bill_id,document_id").eq("client_id",clientId).order("created_at",{ascending:false}).limit(100);
   if(body.status==="open")query=query.in("status",["open","assigned","in_review"]);
   const {data,error}=await query;if(error)return reply({error:"Could not load exception queue"},403);
   return reply({exceptions:data??[]});
  }
  if(body.action==="update"){
   const exceptionId=String(body.exception_id??"");const nextStatus=String(body.status??"");
   if(!exceptionId||!["open","in_review","resolved","dismissed"].includes(nextStatus))return reply({error:"exception_id and a supported status are required"},400);
   const {data:updated,error:updateError}=await db.rpc("update_ap_exception_status",{p_exception_id:exceptionId,p_status:nextStatus});
   if(updateError||!updated?.length)return reply({error:"Could not update exception or record its event"},403);
   return reply({exception:updated[0],message:"Exception status and event history were updated atomically."});
  }
  return reply({error:"action must be list or update"},400);
 }catch(error){console.error("ap-exception-queue",error);return reply({error:error instanceof Error?error.message:"Exception request failed"},400);}
});
