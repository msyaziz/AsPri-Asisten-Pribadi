/* Konfigurasi Tailwind CDN sesuai design-system.md §12.2 */
window.tailwind = window.tailwind || {};
window.tailwind.config = {
  theme: {
    extend: {
      colors: {
        pd: '#145343',
        p: '#1D7A62',
        pl: '#27A583',
        pt: '#E3F4EE',
        canvas: '#F5F8F7',
        line: '#E2E8E6',
        ink: '#13201C',
        mute: '#647470',
        coral: '#F26444',
        'coral-tint': '#FDECE8',
        cobalt: '#3B7DED',
        'cobalt-tint': '#E8F0FD',
        amber: '#F59E0B',
        'amber-tint': '#FEF3C7',
        rose: '#EC4899',
        'rose-tint': '#FCE7F3',
        violet: '#8B5CF6',
        'violet-tint': '#EDE9FE',
      },
      borderRadius: {
        chk: '4px',
        micro: '6px',
        control: '8px',
        'control-lg': '10px',
        sub: '12px',
        card: '16px',
        'card-lg': '20px',
      },
      fontFamily: {
        sans: ['Plus Jakarta Sans', 'DM Sans', 'Inter', '-apple-system', 'BlinkMacSystemFont', 'sans-serif'],
      },
    },
  },
};
