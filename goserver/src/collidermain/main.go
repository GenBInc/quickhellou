package main

import (
	"collider"
	"flag"
	"log"
	"os"
	"strconv"
)

// The defaults come from the environment, so docker compose can set them.
// TLS is on by default: the room server always hands browsers a wss:// URL.
var tls = flag.Bool("tls", envBool("COLLIDER_TLS", true), "whether TLS is used (env COLLIDER_TLS)")
var port = flag.Int("port", envInt("COLLIDER_SERVER_PORT", 8099), "The TCP port that the server listens on (env COLLIDER_SERVER_PORT)")
var roomSrv = flag.String("room-server", os.Getenv("COLLIDER_ROOM_SERVER"),
	"Origin of the room server, such as https://example.com, notified when clients and rooms go away; empty disables it (env COLLIDER_ROOM_SERVER)")

func main() {
	flag.Parse()

	log.Printf("Starting collider: tls = %t, port = %d, room-server=%q", *tls, *port, *roomSrv)

	c := collider.NewCollider(*roomSrv)
	// Shared with the room server, which hands out the client tokens.
	secret := os.Getenv("COLLIDER_SECRET")
	c.SetSecret(secret)
	if secret == "" {
		log.Printf("WARNING: COLLIDER_SECRET is not set: client tokens are not checked")
	}
	c.Run(*port, *tls)
}

func envBool(key string, fallback bool) bool {
	if v, err := strconv.ParseBool(os.Getenv(key)); err == nil {
		return v
	}
	return fallback
}

func envInt(key string, fallback int) int {
	if v, err := strconv.Atoi(os.Getenv(key)); err == nil {
		return v
	}
	return fallback
}
