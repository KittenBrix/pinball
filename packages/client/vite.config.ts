import { defineConfig } from "vite";
export default defineConfig({
  // host: listen on all interfaces (LAN / Tailscale); allowedHosts: accept Tailscale MagicDNS names
  server: { host: true, allowedHosts: [".ts.net"] },
  build: { target: "es2022" },
});
