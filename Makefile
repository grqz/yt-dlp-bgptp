PYVENV ?= .venv

.ONESHELL:
.SHELLFLAGS = -ec
.PHONY: fmt fmtpy fmtts ts docker docker_deno docker_node test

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

docker: docker_deno docker_node

docker_deno:
	docker buildx build server --load -t bgptp:deno --target server_deno

docker_node:
	docker buildx build server --load -t bgptp:node --target server_node

test:
	BGPTP_NODE_DOCKER=bgptp:node BGPTP_DENO_DOCKER=bgptp:deno \
	  .venv/bin/python -m unittest \
	  $(if $(FILTER),-k "$(FILTER)") \
	  $(if $(VERBOSE),-v)
