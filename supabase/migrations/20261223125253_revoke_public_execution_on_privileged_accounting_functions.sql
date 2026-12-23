REVOKE EXECUTE ON FUNCTION public.ensure_accounting_period(uuid, uuid, date) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.ensure_finance_accounts(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.post_invoice_to_gl(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.trg_post_invoice_to_gl() FROM PUBLIC, anon, authenticated;
