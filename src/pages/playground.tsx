import Head from "next/head";
import dynamic from "next/dynamic";
import { Analytics } from "@vercel/analytics/react";

const PlaygroundApp = dynamic(
  () => import("../components/playground/PlaygroundApp"),
  {
    ssr: false,
    loading: () => (
      <div
        style={{
          minHeight: "100vh",
          background: "#0D0D12",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <div
          style={{
            fontFamily: "'Jersey10', monospace",
            fontSize: "0.55rem",
            color: "#78B04A",
            letterSpacing: "0.1em",
            opacity: 0.6,
          }}
        >
          LOADING WORLD...
        </div>
      </div>
    ),
  },
);

export default function PlaygroundPage() {
  return (
    <>
      <Head>
        <title>Playground | Keyyard</title>
        <meta
          name="description"
          content="Drive a hover bike down the Career Road: a Minecraft-style voxel world where every sign and stop is a chapter of Keyyard's journey as a Minecraft Bedrock developer."
        />
        <link rel="canonical" href="https://keyyard.xyz/playground" />
        <meta property="og:title" content="Playground | Keyyard" />
        <meta property="og:description" content="A drivable voxel world built with Three.js. The road is the career." />
        <meta property="og:url" content="https://keyyard.xyz/playground" />
        <meta property="og:image" content="https://keyyard.xyz/keyyard.png" />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
      </Head>
      <Analytics />
      <PlaygroundApp />
    </>
  );
}
