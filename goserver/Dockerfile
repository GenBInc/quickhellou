# Pinned so a rebuild does not silently change the Go version; bump on purpose.
FROM golang:1.27-alpine AS build

WORKDIR /goserver/src/collidermain
COPY src /goserver/src
# go.mod and go.sum are committed: no network module resolution at build time.
RUN CGO_ENABLED=0 go build -mod=readonly -trimpath -o /collidermain .

FROM alpine:3.22
COPY --from=build /collidermain /usr/local/bin/collidermain
WORKDIR /goserver
CMD ["collidermain"]
