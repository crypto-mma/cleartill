.PHONY: test bench lint-hygiene verify

test:
	npm test

bench:
	npm run bench

lint-hygiene:
	npm run lint:hygiene

verify: test lint-hygiene bench
	@echo "ClearTill verification pipeline complete."
