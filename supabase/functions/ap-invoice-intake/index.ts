import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const URL = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

function hex(bytes: Uint8Array) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function extension(type: string) {
  return ({ "application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg", "image/tiff": "tif" } as Record<string,string>)[type];
}
function signatureOkay(bytes: Uint8Array, type: string) {
  if (type === "application/pdf") return new TextDecoder().decode(bytes.slice(0,5)) === "%PDF-";
  if (type === "image/png") return [137,80,78,71,13,10,26,10].every((v,i) => bytes[i] === v);
  if (type === "image/jpeg") return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (type === "image/tiff") return (bytes[0] === 73 && bytes[1] === 73 && bytes[2] === 42 && bytes[3] === 0) || (bytes[0] === 77 && bytes[1] === 77 && bytes[2] === 0 && bytes[3] === 42);
  return false;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405);
  const authorization = req.headers.get("Authorization");
  if (!authorization) return reply({ error: "Sign-in required" }, 401);

  const db = createClient(URL, ANON, { global: { headers: { Authorization: authorization } } });
  const { data: auth, error: authError } = await db.auth.getUser();
  if (authError || !auth.user) return reply({ error: "Invalid session" }, 401);

  let storagePath = "";
  try {
    const form = await req.formData();
    const clientId = String(form.get("client_id") ?? "");
    const file = form.get("file");
    if (!clientId || !(file instanceof File)) return reply({ error: "client_id and file are required" }, 400);
    if (file.size < 1 || file.size > 20 * 1024 * 1024) return reply({ error: "File must be between 1 byte and 20 MB" }, 413);
    const type = file.type.toLowerCase();
    if (!extension(type)) return reply({ error: "Only PDF, PNG, JPEG and TIFF files are accepted" }, 415);

    const { data: business, error: businessError } = await db.from("clients")
      .select("id,organisation_id").eq("id", clientId).single();
    if (businessError || !business) return reply({ error: "Business workspace not found or access denied" }, 404);

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!signatureOkay(bytes, type)) return reply({ error: "File content does not match its declared type" }, 415);
    const digest = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
    const { data: duplicate, error: duplicateError } = await db.from("documents")
      .select("id").eq("organisation_id", business.organisation_id).eq("sha256", digest).maybeSingle();
    if (duplicateError) throw duplicateError;
    if (duplicate) return reply({ error: "This exact file has already been uploaded", duplicate_document_id: duplicate.id }, 409);

    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-120) || "invoice";
    storagePath = business.organisation_id + "/" + clientId + "/" + digest + "." + extension(type);
    const { error: uploadError } = await db.storage.from("ap-invoices").upload(storagePath, bytes, {
      contentType: type, upsert: false, metadata: { original_name: safeName, sha256: digest },
    });
    if (uploadError) throw uploadError;

    const { data: document, error: documentError } = await db.from("documents").insert({
      organisation_id: business.organisation_id, client_id: clientId, storage_path: storagePath,
      original_filename: safeName, mime_type: type, file_size_bytes: file.size, sha256: digest,
      document_type: "supplier_invoice", processing_status: "uploaded",
    }).select("id,organisation_id,client_id,storage_path,original_filename,mime_type,file_size_bytes,sha256,processing_status,created_at").single();
    if (documentError) throw documentError;

    const { data: extraction, error: extractionError } = await db.from("invoice_extractions").insert({
      organisation_id: business.organisation_id, client_id: clientId, document_id: document.id,
      status: "queued", extracted_data: {}, field_confidence: {}, source_evidence: {},
    }).select("id,status,created_at").single();
    if (extractionError) {
      await db.from("documents").delete().eq("id", document.id);
      throw extractionError;
    }
    return reply({ document, extraction, message: "Invoice securely uploaded and queued for extraction. No financial posting or approval was performed." }, 201);
  } catch (error) {
    if (storagePath) await db.storage.from("ap-invoices").remove([storagePath]);
    console.error("ap-invoice-intake", error);
    return reply({ error: error instanceof Error ? error.message : "Upload failed" }, 400);
  }
});
