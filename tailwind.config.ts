import forms from "@tailwindcss/forms";
import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["var(--font-inter)", "Inter", "ui-sans-serif", "system-ui"],
      },
      colors: {
        ink: "#182824",
        muted: "#6d7c76",
        line: "#e6ece8",
        canvas: "#f6f8f6",
        forest: "#174b3a",
        mint: "#dcefe4",
        gold: "#c78c35",
      },
      boxShadow: {
        soft: "0 14px 42px rgba(30, 55, 45, 0.07)",
      },
    },
  },
  plugins: [forms],
};

export default config;
