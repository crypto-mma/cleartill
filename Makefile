.PHONY: test bench lint-hygiene submit-check verify

test:
	npm test

bench:
	npm run bench

lint-hygiene:
	npm run lint:hygiene

submit-check:
	node scripts/submit-check.mjs

verify: test lint-hygiene bench
	@echo "ClearTill verification pipeline complete."
