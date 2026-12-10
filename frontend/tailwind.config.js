/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        rail: "#F7F7F5",
        paper: "#FFFFFF",
        hairline: "#E8E7E3",
        "hairline-strong": "#D3D1CB",
        ink: {
          primary: "#1F2328",
          secondary: "#57606A",
          muted: "#7D8590",
        },
        optic: {
          DEFAULT: "#2563EB",
          hover: "#1D4ED8",
          soft: "#EEF4FF",
          text: "#1E40AF",
        },
        mat: "#16181D",
      },
      fontFamily: {
        sans: ['"Inter"', '"Yu Gothic UI"', '"Hiragino Sans"', '"Noto Sans JP"', "sans-serif"],
        mono: ['"JetBrains Mono"', '"Cascadia Mono"', '"Consolas"', "monospace"],
      },
    },
  },
  plugins: [],
};
