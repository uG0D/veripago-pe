import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'VeriPago · Conciliación Antifraude para Comercio Conversacional',
  description:
    'Verifica pagos de WhatsApp e Instagram contra abonos reales de Yape, Plin, BCP, Interbank y BBVA. Bloquea comprobantes duplicados o editados antes del despacho.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es">
      <body className="min-h-screen bg-slate-50 text-slate-900 antialiased">{children}</body>
    </html>
  );
}
