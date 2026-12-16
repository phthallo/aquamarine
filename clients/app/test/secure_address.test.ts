import { describe, expect, it } from "vitest";
import { secureAddress } from "../src/api";

// The extension index and extension downloads: https anywhere, plain http
// only to this machine, the local network or Tailscale.
describe("secureAddress", () => {
  it.each([
    "https://extensions.example.com/index.json",
    "http://localhost:4400",
    "http://127.0.0.1:4400",
    "http://[::1]:4400",
    "http://10.1.2.3",
    "http://172.16.0.5",
    "http://172.31.255.1",
    "http://192.168.1.5:3000",
    "http://169.254.10.1",
    "http://100.64.0.1",
    "http://100.127.255.254",
    "http://[fd12:3456:789a::1]",
    "http://[fe80::1]",
    "http://nas.local",
    "http://nas.lan",
    "http://nas.home.arpa",
    "http://nas.tail1234.ts.net"
  ])("allows %s", (address) => {
    expect(secureAddress(address)).toBe(true);
  });

  it.each([
    "http://172.32.0.5",
    "http://172.15.0.5",
    "http://192.169.1.5",
    "http://100.63.255.1",
    "http://100.128.0.1",
    "http://8.8.8.8",
    "http://[2001:db8::1]",
    "http://[fc::1]",
    "http://[fe8::1]",
    "http://local.example.com",
    "http://notes.local.example.com",
    "http://mylocal",
    "http://notlan",
    "http://example.ts.net.evil.com",
    "ftp://nas.local",
    "not an address"
  ])("refuses %s", (address) => {
    expect(secureAddress(address)).toBe(false);
  });
});
