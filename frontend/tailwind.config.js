/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
        display: ['Plus Jakarta Sans', 'Inter', 'system-ui', 'sans-serif'],
      },
      colors: {
        tomato: {
          50: '#FFF1F0',
          100: '#FFE0DD',
          200: '#FFC5BF',
          300: '#FF9B91',
          400: '#FF6455',
          500: '#E23744',
          600: '#CB202D',
          700: '#A91722',
          800: '#8B161F',
          900: '#741920',
        },
        fresh: {
          50: '#ECFDF5',
          100: '#D1FAE5',
          500: '#10B981',
          600: '#059669',
          700: '#047857',
        },
        cream: {
          50: '#FFFDF9',
          100: '#FFF8EE',
          200: '#FCEFD9',
        },
        assistant: {
          50: '#F5F3FF',
          100: '#EDE9FE',
          500: '#8B5CF6',
          600: '#7C3AED',
          700: '#6D28D9',
        },
        skyinfo: {
          50: '#F0F9FF',
          100: '#E0F2FE',
          500: '#0EA5E9',
          600: '#0284C7',
          700: '#0369A1',
        },
      },
      boxShadow: {
        soft: '0 4px 20px -2px rgba(15, 23, 42, 0.06), 0 2px 8px -2px rgba(15, 23, 42, 0.04)',
        card: '0 10px 30px -5px rgba(15, 23, 42, 0.08)',
      },
    },
  },
  plugins: [],
};
