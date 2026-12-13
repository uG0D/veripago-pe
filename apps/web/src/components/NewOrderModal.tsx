'use client';

import { useEffect, useState, useRef } from 'react';
import { X, Upload, ClipboardPaste, CheckCircle2, AlertCircle } from 'lucide-react';
import { apiFetch, ApiError, type EntityCode } from '@/lib/api';

interface NewOrderModalProps {
  open: boolean;
  geminiEnabled: boolean;
  defaultCurrency: string;
  onClose: () => void;
  onCreated: () => void;
}

const MAX_VERCEL_IMAGE_BYTES = 3.5 * 1024 * 1024;

async function prepareImageForUpload(original: File): Promise<File> {
  if (!original.type.startsWith('image/') || original.size <= MAX_VERCEL_IMAGE_BYTES) {
    return original;
  }
  try {
    const bitmap = await createImageBitmap(original);
    const maxDim = 2000;
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return original;
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.86),
    );
    if (!blob || blob.size >= original.size) return original;
    const safeName = original.name.replace(/\.[^.]+$/, '') + '.jpg';
    return new File([blob], safeName, { type: 'image/jpeg' });
  } catch {
    return original;
  }
}

export function NewOrderModal({
  open,
  geminiEnabled,
  defaultCurrency,
  onClose,
  onCreated,
}: NewOrderModalProps) {
  const [customerName, setCustomerName] = useState('');
  const [channel, setChannel] = useState<'WHATSAPP' | 'INSTAGRAM' | 'OTRO'>('WHATSAPP');
  const [chatReference, setChatReference] = useState('');
  const [expectedAmount, setExpectedAmount] = useState('');
  const [notes, setNotes] = useState('');

  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  // Campos de apoyo opcionales si aún no se activó GEMINI_API_KEY
  const [hintEntityCode, setHintEntityCode] = useState<EntityCode>('YAPE');
  const [hintOpCode, setHintOpCode] = useState('');
  const [hintAmount, setHintAmount] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  function attachFile(f: File | null) {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setFile(f);
    setPreviewUrl(f && f.type.startsWith('image/') ? URL.createObjectURL(f) : null);
  }

  // Soporte nativo de pegado directo desde WhatsApp Web con Ctrl+V / Cmd+V (RF-201)
  useEffect(() => {
    if (!open) return;
    function onPaste(ev: ClipboardEvent) {
      const items = ev.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const pasted = item.getAsFile();
          if (pasted) {
            attachFile(pasted);
            break;
          }
        }
      }
    }
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, previewUrl]);

  if (!open) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const fd = new FormData();
      fd.append('customerName', customerName);
      fd.append('channel', channel);
      fd.append('chatReference', chatReference);
      fd.append('expectedAmount', expectedAmount);
      fd.append('currency', defaultCurrency);
      fd.append('notes', notes);
      if (file) {
        const preparedFile = await prepareImageForUpload(file);
        fd.append('receipt', preparedFile);
        if (!geminiEnabled && (hintAmount || expectedAmount)) {
          fd.append('hintAmount', hintAmount || expectedAmount);
          fd.append('hintEntityCode', hintEntityCode);
          if (hintOpCode) fd.append('hintOpCode', hintOpCode);
          fd.append('hintSenderName', customerName);
        }
      }

      await apiFetch('/api/v1/orders', { method: 'POST', body: fd });
      setCustomerName('');
      setChatReference('');
      setExpectedAmount('');
      setNotes('');
      setHintOpCode('');
      setHintAmount('');
      attachFile(null);
      onCreated();
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Error al registrar pedido.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 className="text-base font-bold text-slate-900">Nuevo Pedido y Validación de Pago</h2>
            <p className="text-xs text-slate-500">
              Pega una captura directo desde WhatsApp Web con <kbd className="rounded border border-slate-300 bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold">Ctrl+V</kbd>
            </p>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-6">
          {errorMsg && (
            <div className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              <AlertCircle className="h-4 w-4 shrink-0" />
              {errorMsg}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Cliente *</label>
              <input
                required
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="Ej. Carlos Ruiz"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Monto Esperado ({defaultCurrency}) *
              </label>
              <input
                required
                inputMode="decimal"
                value={expectedAmount}
                onChange={(e) => setExpectedAmount(e.target.value)}
                placeholder="120.00"
                className="tabular-nums w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Canal de Venta</label>
              <select
                value={channel}
                onChange={(e) => setChannel(e.target.value as 'WHATSAPP' | 'INSTAGRAM' | 'OTRO')}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              >
                <option value="WHATSAPP">WhatsApp</option>
                <option value="INSTAGRAM">Instagram</option>
                <option value="OTRO">Otro</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Teléfono o @usuario</label>
              <input
                value={chatReference}
                onChange={(e) => setChatReference(e.target.value)}
                placeholder="+51 999 888 777"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Resumen del pedido</label>
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Ej. 2 polos talla M + envío Surco"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>

          {/* Zona Drag & Drop + Ctrl+V */}
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Comprobante de Pago (JPEG, PNG, WebP o PDF · máx. 10 MB)
            </label>
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) attachFile(dropped);
              }}
              onClick={() => fileInputRef.current?.click()}
              className="cursor-pointer rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 p-5 text-center transition hover:border-blue-500 hover:bg-blue-50/40"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf"
                className="hidden"
                onChange={(e) => attachFile(e.target.files?.[0] ?? null)}
              />
              {file ? (
                <div className="flex flex-col items-center gap-2">
                  {previewUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={previewUrl}
                      alt="Vista previa comprobante"
                      className="max-h-40 rounded-lg border border-slate-200 object-contain shadow-sm"
                    />
                  )}
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                    <CheckCircle2 className="h-4 w-4" />
                    {file.name} ({Math.round(file.size / 1024)} KB)
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-1.5 text-slate-500">
                  <div className="flex items-center gap-2 text-blue-700">
                    <Upload className="h-5 w-5" />
                    <ClipboardPaste className="h-5 w-5" />
                  </div>
                  <p className="text-sm font-medium text-slate-700">
                    Arrastra la captura, haz clic o presiona Ctrl+V
                  </p>
                  <p className="text-xs text-slate-400">Opcional: también puedes adjuntarlo después</p>
                </div>
              )}
            </div>
          </div>

          {file && !geminiEnabled && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5">
              <p className="mb-2 text-xs font-semibold text-amber-900">
                Modo sin GEMINI_API_KEY: datos opcionales para simular extracción OCR
              </p>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <select
                  value={hintEntityCode}
                  onChange={(e) => setHintEntityCode(e.target.value as EntityCode)}
                  className="rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="YAPE">Yape</option>
                  <option value="PLIN">Plin</option>
                  <option value="BCP">BCP</option>
                  <option value="INTERBANK">Interbank</option>
                  <option value="BBVA">BBVA</option>
                </select>
                <input
                  value={hintOpCode}
                  onChange={(e) => setHintOpCode(e.target.value)}
                  placeholder="N° Operación (ej. OP123)"
                  className="rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs"
                />
                <input
                  value={hintAmount}
                  onChange={(e) => setHintAmount(e.target.value)}
                  placeholder={`Monto (${expectedAmount || '120.00'})`}
                  className="rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-blue-700 px-5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-800 disabled:opacity-60"
            >
              {submitting ? 'Analizando...' : file ? 'Registrar y Verificar' : 'Registrar Pedido'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
