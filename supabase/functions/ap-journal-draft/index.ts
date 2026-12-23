import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const URL=Deno.env.get("SUPABASE_URL")!, ANON=Deno.env.get("SUPABASE_ANON_KEY")!;
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return reply({error:"Method not allowed"},405);
 const authorization=req.headers.get("Authorization");if(!authorization)return reply({error:"Sign-in required"},401);
 const db=createClient(URL,ANON,{global:{headers:{Authorization:authorization}}});
 const {data:auth,error:authError}=await db.auth.getUser();if(authError||!auth.user)return reply({error:"Invalid session"},401);
 try{
  const body=await req.json(), clientId=String(body.client_id??"");
  if(body.action==="list"){
   if(!clientId)return reply({error:"client_id is required"},400);
   const [accounts,mappings,bills]=await Promise.all([
    db.from("chart_of_accounts").select("id,account_code,account_name,account_type,active").eq("client_id",clientId).eq("active",true).order("account_code"),
    db.from("ap_account_mappings").select("mapping_type,account_id").eq("client_id",clientId),
    db.from("bills").select("id,bill_number,bill_date,currency,subtotal,tax_amount,total_amount,status").eq("client_id",clientId).eq("status","approved").order("bill_date",{ascending:false}).limit(100)
   ]);
   if(accounts.error||mappings.error||bills.error)return reply({error:"Could not load accounting configuration or approved bills"},403);
   return reply({accounts:accounts.data??[],mappings:mappings.data??[],bills:bills.data??[]});
  }
  if(body.action==="map"){
   const {data,error}=await db.rpc("set_ap_account_mapping",{p_client_id:clientId,p_mapping_type:String(body.mapping_type??""),p_account_id:String(body.account_id??"")});
   if(error)return reply({error:error.message},403);
   return reply({result:data});
  }
  if(body.action==="prepare"){
   const billId=String(body.bill_id??"");if(!billId)return reply({error:"bill_id is required"},400);
   const {data,error}=await db.rpc("prepare_ap_journal_draft",{p_bill_id:billId});
   if(error)return reply({error:error.message},403);
   const journalId=data?.journal_entry_id;
   let journal=null,lines=[];
   if(journalId){
    const [j,l]=await Promise.all([
     db.from("journal_entries").select("id,journal_number,entry_date,description,status").eq("id",journalId).single(),
     db.from("journal_lines").select("id,description,debit,credit,chart_of_accounts(account_code,account_name)").eq("journal_entry_id",journalId).order("created_at")
    ]);
    if(j.error||l.error)return reply({error:"Draft created but could not reload journal details"},500);
    journal=j.data;lines=l.data??[];
   }
   return reply({result:data,journal,lines});
  }
  return reply({error:"action must be list, map or prepare"},400);
 }catch(error){console.error("ap-journal-draft",error);return reply({error:error instanceof Error?error.message:"Journal preparation failed"},400);}
});