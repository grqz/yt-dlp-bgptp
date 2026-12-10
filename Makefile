PYVENV ?= .venv

.ONESHELL:
.SHELLFLAGS = -ec
.PHONY: fmt fmtpy fmtts ts

fmt: fmtpy fmtts

fmtpy:
	echo 'Running ruff'
	$(PYVENV)/bin/ruff check --fix plugin/
	echo 'Running autopep8'
	$(PYVENV)/bin/autopep8 --in-place plugin/

fmtts:
	cd server
	npm run fmt

ts:
	cd server
	npm ci
	npm run build
