import type { Metadata } from 'next';
import { ThemeProvider } from '@/components/ThemeProvider';
import './globals.css';

export const metadata: Metadata = {
  title: 'VeriPago · Conciliación Antifraude para Comercio Conversacional',
  description:
    'Verifica pagos de WhatsApp e Instagram contra abonos reales de Yape, Plin, BCP, Interbank y BBVA. Bloquea comprobantes duplicados o editados antes del despacho.',
};

const THEME_INIT_SCRIPT = `(function(){try{var m=localStorage.getItem('veripago-theme');var d=m==='dark'||(m==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);if(d){document.documentElement.classList.add('dark');}}catch(e){}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen bg-[var(--bg-canvas)] text-[var(--ink-primary)] antialiased">
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
