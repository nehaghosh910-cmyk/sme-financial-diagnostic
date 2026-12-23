-- AP workflow foundation; applied to SME_FinTech on 2026-12-23.
ALTER TABLE public.documents
  ADD COLUMN IF NOT EXISTS original_filename text,
  ADD COLUMN IF NOT EXISTS mime_type text,
  ADD COLUMN IF NOT EXISTS file_size_bytes bigint,
  ADD COLUMN IF NOT EXISTS sha256 text,
  ADD COLUMN IF NOT EXISTS document_type text NOT NULL DEFAULT 'supporting',
  ADD COLUMN IF NOT EXISTS processing_status text NOT NULL DEFAULT 'uploaded',
  ADD COLUMN IF NOT EXISTS bill_id uuid REFERENCES public.bills(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS documents_org_sha256_unique ON public.documents(organisation_id,sha256) WHERE sha256 IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.purchase_orders (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organisation_id uuid NOT NULL REFERENCES public.organisations(id),
 client_id uuid NOT NULL REFERENCES public.clients(id), vendor_id uuid REFERENCES public.vendors(id),
 po_number text NOT NULL, po_date date NOT NULL DEFAULT CURRENT_DATE, currency text NOT NULL DEFAULT 'INR',
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('draft','open','partially_received','received','closed','cancelled')),
 total_amount numeric(18,2) NOT NULL DEFAULT 0 CHECK(total_amount>=0), created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(client_id,po_number), UNIQUE(id,organisation_id,client_id)
);
CREATE TABLE IF NOT EXISTS public.purchase_order_lines (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organisation_id uuid NOT NULL REFERENCES public.organisations(id),
 client_id uuid NOT NULL REFERENCES public.clients(id), purchase_order_id uuid NOT NULL REFERENCES public.purchase_orders(id) ON DELETE CASCADE,
 line_number integer NOT NULL, item_code text, description text NOT NULL, quantity numeric(18,4) NOT NULL CHECK(quantity>0),
 unit_price numeric(18,4) NOT NULL CHECK(unit_price>=0), tax_rate numeric(8,4) NOT NULL DEFAULT 0 CHECK(tax_rate>=0),
 line_total numeric(18,2) NOT NULL CHECK(line_total>=0), created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(purchase_order_id,line_number)
);
CREATE TABLE IF NOT EXISTS public.goods_receipts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organisation_id uuid NOT NULL REFERENCES public.organisations(id),
 client_id uuid NOT NULL REFERENCES public.clients(id), purchase_order_id uuid NOT NULL REFERENCES public.purchase_orders(id),
 receipt_number text NOT NULL, receipt_date date NOT NULL DEFAULT CURRENT_DATE,
 status text NOT NULL DEFAULT 'received' CHECK(status IN ('draft','received','rejected','cancelled')),
 reference text, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(client_id,receipt_number)
);
CREATE TABLE IF NOT EXISTS public.goods_receipt_lines (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organisation_id uuid NOT NULL REFERENCES public.organisations(id),
 client_id uuid NOT NULL REFERENCES public.clients(id), goods_receipt_id uuid NOT NULL REFERENCES public.goods_receipts(id) ON DELETE CASCADE,
 purchase_order_line_id uuid NOT NULL REFERENCES public.purchase_order_lines(id), quantity_received numeric(18,4) NOT NULL CHECK(quantity_received>0),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.invoice_extractions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organisation_id uuid NOT NULL REFERENCES public.organisations(id),
 client_id uuid NOT NULL REFERENCES public.clients(id), document_id uuid NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE,
 extraction_version integer NOT NULL DEFAULT 1,
 status text NOT NULL DEFAULT 'pending_review' CHECK(status IN ('queued','processing','extracted','pending_review','accepted','rejected','failed')),
 extracted_data jsonb NOT NULL DEFAULT '{}'::jsonb, field_confidence jsonb NOT NULL DEFAULT '{}'::jsonb,
 source_evidence jsonb NOT NULL DEFAULT '{}'::jsonb, model_name text, reviewed_by uuid REFERENCES auth.users(id),
 reviewed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(document_id,extraction_version)
);
CREATE TABLE IF NOT EXISTS public.bill_po_matches (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organisation_id uuid NOT NULL REFERENCES public.organisations(id),
 client_id uuid NOT NULL REFERENCES public.clients(id), bill_id uuid NOT NULL REFERENCES public.bills(id) ON DELETE CASCADE,
 purchase_order_id uuid NOT NULL REFERENCES public.purchase_orders(id),
 match_status text NOT NULL DEFAULT 'pending' CHECK(match_status IN ('pending','matched','partially_matched','variance','unmatched','blocked')),
 match_summary jsonb NOT NULL DEFAULT '{}'::jsonb, evaluated_at timestamptz NOT NULL DEFAULT now(),
 evaluated_by uuid REFERENCES auth.users(id), UNIQUE(bill_id,purchase_order_id)
);
CREATE TABLE IF NOT EXISTS public.approval_policies (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organisation_id uuid NOT NULL REFERENCES public.organisations(id),
 client_id uuid NOT NULL REFERENCES public.clients(id), policy_name text NOT NULL, policy_version integer NOT NULL DEFAULT 1,
 currency text NOT NULL DEFAULT 'INR', minimum_amount numeric(18,2) NOT NULL DEFAULT 0 CHECK(minimum_amount>=0),
 maximum_amount numeric(18,2), required_approvals integer NOT NULL DEFAULT 1 CHECK(required_approvals>0),
 rules jsonb NOT NULL DEFAULT '{}'::jsonb, active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(maximum_amount IS NULL OR maximum_amount>=minimum_amount), UNIQUE(client_id,policy_name,policy_version)
);
CREATE TABLE IF NOT EXISTS public.approval_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organisation_id uuid NOT NULL REFERENCES public.organisations(id),
 client_id uuid NOT NULL REFERENCES public.clients(id), bill_id uuid NOT NULL REFERENCES public.bills(id) ON DELETE CASCADE,
 policy_id uuid REFERENCES public.approval_policies(id),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','returned','cancelled')),
 requested_amount numeric(18,2) NOT NULL CHECK(requested_amount>=0), policy_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
 requested_by uuid REFERENCES auth.users(id), assigned_to uuid REFERENCES auth.users(id), requested_at timestamptz NOT NULL DEFAULT now(),
 due_at timestamptz, completed_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS approval_requests_one_pending_per_bill ON public.approval_requests(bill_id) WHERE status='pending';
CREATE TABLE IF NOT EXISTS public.approval_decisions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organisation_id uuid NOT NULL REFERENCES public.organisations(id),
 client_id uuid NOT NULL REFERENCES public.clients(id), approval_request_id uuid NOT NULL REFERENCES public.approval_requests(id) ON DELETE CASCADE,
 approver_id uuid NOT NULL REFERENCES auth.users(id), decision text NOT NULL CHECK(decision IN ('approved','rejected','returned')),
 comments text, decided_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.exception_cases (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organisation_id uuid NOT NULL REFERENCES public.organisations(id),
 client_id uuid NOT NULL REFERENCES public.clients(id), bill_id uuid REFERENCES public.bills(id) ON DELETE CASCADE,
 document_id uuid REFERENCES public.documents(id) ON DELETE SET NULL, category text NOT NULL, reason_code text NOT NULL,
 severity text NOT NULL DEFAULT 'medium' CHECK(severity IN ('low','medium','high','critical')),
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','assigned','in_review','resolved','dismissed')),
 details jsonb NOT NULL DEFAULT '{}'::jsonb, assigned_to uuid REFERENCES auth.users(id), due_at timestamptz,
 resolved_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.exception_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organisation_id uuid NOT NULL REFERENCES public.organisations(id),
 client_id uuid NOT NULL REFERENCES public.clients(id), exception_case_id uuid NOT NULL REFERENCES public.exception_cases(id) ON DELETE CASCADE,
 actor_id uuid REFERENCES auth.users(id), event_type text NOT NULL, details jsonb NOT NULL DEFAULT '{}'::jsonb,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS purchase_orders_client_vendor_idx ON public.purchase_orders(client_id,vendor_id,po_date);
CREATE INDEX IF NOT EXISTS purchase_order_lines_po_idx ON public.purchase_order_lines(purchase_order_id);
CREATE INDEX IF NOT EXISTS goods_receipts_po_idx ON public.goods_receipts(purchase_order_id,receipt_date);
CREATE INDEX IF NOT EXISTS invoice_extractions_document_idx ON public.invoice_extractions(document_id,created_at DESC);
CREATE INDEX IF NOT EXISTS bill_po_matches_bill_idx ON public.bill_po_matches(bill_id);
CREATE INDEX IF NOT EXISTS approval_requests_queue_idx ON public.approval_requests(client_id,status,requested_at);
CREATE INDEX IF NOT EXISTS exception_cases_queue_idx ON public.exception_cases(client_id,status,severity,created_at);

DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['purchase_orders','purchase_order_lines','goods_receipts','goods_receipt_lines','invoice_extractions','bill_po_matches','approval_policies','approval_requests','approval_decisions','exception_cases','exception_events'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON public.%I TO authenticated',t);
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=t AND policyname=t||'_org_member') THEN
   EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO authenticated USING (public.is_org_member(organisation_id)) WITH CHECK (public.is_org_member(organisation_id))',t||'_org_member',t);
  END IF;
 END LOOP;
END $$;

GRANT SELECT,INSERT,UPDATE ON public.documents TO authenticated;
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES('ap-invoices','ap-invoices',false,20971520,ARRAY['application/pdf','image/png','image/jpeg','image/tiff'])
ON CONFLICT(id) DO UPDATE SET public=false,file_size_limit=20971520,allowed_mime_types=ARRAY['application/pdf','image/png','image/jpeg','image/tiff'];
DO $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname='ap_invoice_objects_member_read') THEN
  CREATE POLICY ap_invoice_objects_member_read ON storage.objects FOR SELECT TO authenticated USING(bucket_id='ap-invoices' AND CASE WHEN split_part(name,'/',1) ~* '^[0-9a-f-]{36}$' THEN public.is_org_member(split_part(name,'/',1)::uuid) ELSE false END);
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname='ap_invoice_objects_member_insert') THEN
  CREATE POLICY ap_invoice_objects_member_insert ON storage.objects FOR INSERT TO authenticated WITH CHECK(bucket_id='ap-invoices' AND CASE WHEN split_part(name,'/',1) ~* '^[0-9a-f-]{36}$' THEN public.is_org_member(split_part(name,'/',1)::uuid) ELSE false END);
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname='ap_invoice_objects_member_update') THEN
  CREATE POLICY ap_invoice_objects_member_update ON storage.objects FOR UPDATE TO authenticated USING(bucket_id='ap-invoices' AND CASE WHEN split_part(name,'/',1) ~* '^[0-9a-f-]{36}$' THEN public.is_org_member(split_part(name,'/',1)::uuid) ELSE false END) WITH CHECK(bucket_id='ap-invoices' AND CASE WHEN split_part(name,'/',1) ~* '^[0-9a-f-]{36}$' THEN public.is_org_member(split_part(name,'/',1)::uuid) ELSE false END);
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname='ap_invoice_objects_member_delete') THEN
  CREATE POLICY ap_invoice_objects_member_delete ON storage.objects FOR DELETE TO authenticated USING(bucket_id='ap-invoices' AND CASE WHEN split_part(name,'/',1) ~* '^[0-9a-f-]{36}$' THEN public.is_org_member(split_part(name,'/',1)::uuid) ELSE false END);
 END IF;
END $$;
