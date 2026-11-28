import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["192.168.1.5"],
  // These public values are required by browser-side wallet calls.
  env: {
    NEXT_STIPEND_CONTRACT_ADDRESS: process.env.NEXT_STIPEND_CONTRACT_ADDRESS,
    NEXT_WALLETCONNECT_PROJECT_ID: process.env.NEXT_WALLETCONNECT_PROJECT_ID,
  },
};

export default nextConfig;
