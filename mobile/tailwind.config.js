/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/**/*.{js,jsx,ts,tsx}'],
  presets: [require('nativewind/preset')],
  theme: {
    extend: {
      colors: {
        background: '#F6F7F9',
        foreground: '#101828',
        card: '#FFFFFF',
        'card-foreground': '#101828',
        muted: '#F2F4F7',
        'muted-foreground': '#667085',
        border: '#E4E7EC',
        input: '#D0D5DD',
        primary: '#1D4ED8',
        'primary-foreground': '#FFFFFF',
        destructive: '#D92D20',
        'destructive-foreground': '#FFFFFF',
        success: '#067647',
        warning: '#B54708',
        info: '#175CD3',
        accent: '#EFF4FF',
        'accent-foreground': '#1D4ED8',
      },
      fontSize: {
        '2xs': ['10px', '14px'],
      },
    },
  },
  plugins: [],
};
