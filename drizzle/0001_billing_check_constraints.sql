ALTER TABLE "books" ADD CONSTRAINT "books_page_count_positive" CHECK ("books"."page_count" > 0);--> statement-breakpoint
ALTER TABLE "recordings" ADD CONSTRAINT "recordings_duration_seconds_nonnegative" CHECK ("recordings"."duration_seconds" >= 0);--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_monthly_price_kes_nonnegative" CHECK ("subscriptions"."monthly_price_kes" >= 0);--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_ends_on_after_started_on" CHECK ("subscriptions"."ends_on" >= "subscriptions"."started_on");