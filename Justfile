default: build

format:
    bun run format

check:
    bun run check

test:
    bun test

build:
    bun run build

build-standalone:
    bun run build:standalone
