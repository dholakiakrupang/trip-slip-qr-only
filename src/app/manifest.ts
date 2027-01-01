import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "TripSlip QR Fast — Zero-API Trip Scanner",
    short_name: "TripSlip QR",
    description:
      "Fast live rear-camera QR scanner & 3-value weighbridge entry PWA for Gujarat Royalty Passes.",
    start_url: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#F6F7F4",
    theme_color: "#0F172A",
    icons: [
      {
        src: "/icons/icon-192.png",
        sizes: "192x192",
        type: "image/png",
      },
      {
        src: "/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
