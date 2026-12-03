import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import { supabase } from "./lib/supabase";

const CODE_RE = /^SM-[A-HJ-NP-Z2-9]{6}$/;
const BARE_RE = /^[A-HJ-NP-Z2-9]{6}$/;

function normalizeCode(raw: string) {
  const value = raw.trim().toUpperCase();
  return BARE_RE.test(value) ? `SM-${value}` : value;
}

const money = (n: number) =>
  `$${n.toLocaleString("es-MX", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

type DeskTournament = {
  id: string;
  name: string;
  entry_fee: number;
  registration_open: boolean;
  bracket_generated_at: string | null;
};

type Found = {
  user_id: string;
  code: string;
  full_name: string;
  gamer_tag: string;
  pre_id: string | null;
  pre_status: string | null;
  site_banned: boolean;
  tournament_banned: boolean;
  enrolled: boolean;
};

type BanRow = {
  ban_id: string;
  user_id: string;
  code: string;
  full_name: string;
  gamer_tag: string;
  scope: "site" | "tournament";
  reason: string | null;
  banned_by_email: string | null;
  created_at: string;
  can_unban: boolean;
};

function Scanner({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;
  const [error, setError] = useState("");

  useEffect(() => {
    let stopped = false;
    let done = false;
    let timer = 0;

    async function start() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setError("Este navegador no permite usar la cámara. Escribe el código a mano.");
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
      } catch {
        setError("No se pudo abrir la cámara. Revisa el permiso del navegador o escribe el código a mano.");
        return;
      }

      const video = videoRef.current;
      const stream = streamRef.current;
      if (!video || !stream) return;

      video.srcObject = stream;
      try {
        await video.play();
      } catch {
        /* el navegador la inicia por su cuenta */
      }

      timer = window.setInterval(() => {
        const v = videoRef.current;
        const c = canvasRef.current;
        if (!v || !c || v.videoWidth === 0 || done) return;

        const w = Math.min(v.videoWidth, 640);
        const h = Math.round((v.videoHeight * w) / v.videoWidth);
        c.width = w;
        c.height = h;

        const ctx = c.getContext("2d", { willReadFrequently: true });
        if (!ctx) return;

        ctx.drawImage(v, 0, 0, w, h);
        const image = ctx.getImageData(0, 0, w, h);
        const result = jsQR(image.data, w, h, { inversionAttempts: "dontInvert" });

        if (result) {
          const code = normalizeCode(result.data);
          if (CODE_RE.test(code)) {
            done = true;
            onCodeRef.current(code);
          }
        }
      }, 200);
    }

    void start();

    return () => {
      stopped = true;
      window.clearInterval(timer);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, []);

  return (
    <div className="scanner">
      <video ref={videoRef} playsInline muted />
      <canvas ref={canvasRef} style={{ display: "none" }} />
      <div className="scanner-frame" aria-hidden="true" />
      <p className="scanner-msg">{error || "Apunta la cámara al QR del jugador"}</p>
      <button className="secondary-btn" onClick={onClose}>
        CERRAR CÁMARA
      </button>
    </div>
  );
}

export function StaffDesk({
  tournament,
  isOwner,
  onChanged,
  incomingCode,
  onIncomingHandled,
}: {
  tournament: DeskTournament;
  isOwner: boolean;
  onChanged: () => void;
  incomingCode: string | null;
  onIncomingHandled: () => void;
}) {

  const [codeInput, setCodeInput] = useState("");
  const [scanning, setScanning] = useState(false);
  const [found, setFound] = useState<Found | null>(null);
  const [method, setMethod] = useState("cash");
  const [amount, setAmount] = useState(String(tournament.entry_fee ?? 0));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [bans, setBans] = useState<BanRow[]>([]);

  const open = tournament.registration_open && !tournament.bracket_generated_at;

  const topRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!incomingCode) return;
    topRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    void lookup(incomingCode);
    onIncomingHandled();
  }, [incomingCode]);

  async function loadBans() {
    const { data, error } = await supabase.rpc("list_bans", { p_tournament_id: tournament.id });
    if (error) {
      console.error("Error cargando baneos:", error.message);
      return;
    }
    setBans((data ?? []) as BanRow[]);
  }

  useEffect(() => {
    setFound(null);
    setMessage("");
    setCodeInput("");
    setScanning(false);
    setAmount(String(tournament.entry_fee ?? 0));
    void loadBans();
    const timer = window.setInterval(() => void loadBans(), 8000);
    return () => window.clearInterval(timer);
  }, [tournament.id]);

  async function lookup(raw: string) {
    const code = normalizeCode(raw);
    setMessage("");

    if (!CODE_RE.test(code)) {
      setMessage("El código debe verse así: SM-ABC234.");
      return;
    }

    setBusy(true);
    const { data, error } = await supabase.rpc("lookup_by_code", {
      p_tournament_id: tournament.id,
      p_code: code,
    });
    setBusy(false);

    if (error) {
      console.error("Error buscando código:", error.message);
      setMessage(error.message);
      return;
    }

    const row = ((data ?? []) as Found[])[0];
    if (!row) {
      setFound(null);
      setMessage("No existe ningún jugador con ese código.");
      return;
    }

    setFound(row);
    setCodeInput(row.code);
    setMethod("cash");
    setAmount(String(tournament.entry_fee ?? 0));
    setReason("");
  }

  function onScanned(code: string) {
    setScanning(false);
    void lookup(code);
  }

  async function enroll() {
    if (!found) return;

    const value = method === "free" ? 0 : Number(amount.replace(",", "."));
    if (!Number.isFinite(value) || value < 0 || value > 99999) {
      setMessage("Escribe un monto válido.");
      return;
    }

    const label = method === "cash" ? "efectivo" : method === "transfer" ? "transferencia" : "sin costo";
    const confirmed = window.confirm(
      `Validar a ${found.gamer_tag} (${found.code})\n${found.full_name}\n\nCobro: ${money(value)} en ${label}.\n\nSe dará de alta en "${tournament.name}". ¿Continuar?`,
    );
    if (!confirmed) return;

    setBusy(true);
    setMessage("");
    const { error } = await supabase.rpc("enroll_by_code", {
      p_tournament_id: tournament.id,
      p_code: found.code,
      p_method: method,
      p_amount: value,
    });
    setBusy(false);

    if (error) {
      console.error("Error dando de alta:", error.message);
      setMessage(`No se pudo dar de alta: ${error.message}`);
      return;
    }

    const tag = found.gamer_tag;
    await lookup(found.code);
    setMessage(`${tag} quedó dado de alta.`);
    onChanged();
  }

  async function restore() {
    if (!found || !found.pre_id) return;

    const confirmed = window.confirm(
      `¿Restaurar la solicitud de ${found.gamer_tag} (${found.code})? Volverá a pendientes.`,
    );
    if (!confirmed) return;

    setBusy(true);
    setMessage("");
    const { error } = await supabase.rpc("reopen_preregistration", { p_pre_id: found.pre_id });
    setBusy(false);

    if (error) {
      console.error("Error restaurando:", error.message);
      setMessage(`No se pudo restaurar: ${error.message}`);
      return;
    }

    const tag = found.gamer_tag;
    await lookup(found.code);
    setMessage(`La solicitud de ${tag} volvió a pendientes.`);
    onChanged();
  }

  async function ban(site: boolean) {
    if (!found) return;

    const text = reason.trim();
    if (text.length > 200) {
      setMessage("El motivo no puede pasar de 200 caracteres.");
      return;
    }

    const confirmed = window.confirm(
      `¿Banear a ${found.gamer_tag} (${found.code}) ${
        site ? "de TODA la página" : `del torneo "${tournament.name}"`
      }?\n\nNo podrá reservar ni ser inscrito${site ? " en ningún torneo" : " aquí"}.`,
    );
    if (!confirmed) return;

    setBusy(true);
    setMessage("");
    const { error } = await supabase.rpc("ban_user", {
      p_user: found.user_id,
      p_tournament: site ? null : tournament.id,
      p_reason: text || null,
    });
    setBusy(false);

    if (error) {
      console.error("Error baneando:", error.message);
      setMessage(`No se pudo banear: ${error.message}`);
      return;
    }

    const tag = found.gamer_tag;
    await lookup(found.code);
    await loadBans();
    setMessage(`${tag} fue baneado.`);
    onChanged();
  }

  async function unban(row: BanRow) {
    const confirmed = window.confirm(`¿Levantar el baneo de ${row.gamer_tag} (${row.code})?`);
    if (!confirmed) return;

    setBusy(true);
    setMessage("");
    const { error } = await supabase.rpc("unban_user", { p_ban_id: row.ban_id });
    setBusy(false);

    if (error) {
      console.error("Error levantando baneo:", error.message);
      setMessage(`No se pudo levantar: ${error.message}`);
      return;
    }

    await loadBans();
    if (found && found.user_id === row.user_id) await lookup(found.code);
    setMessage(`Baneo de ${row.gamer_tag} levantado.`);
    onChanged();
  }

  const banned = found ? found.site_banned || found.tournament_banned : false;
  const userBans = found ? bans.filter((b) => b.user_id === found.user_id) : [];

  const statusChip = (f: Found) =>
    f.enrolled
      ? "✓ YA INSCRITO"
      : f.pre_status === "pending"
        ? "RESERVÓ: PENDIENTE"
        : f.pre_status === "rejected"
          ? "SOLICITUD RECHAZADA"
          : f.pre_status === "cancelled"
            ? "CANCELÓ SU RESERVA"
            : "SIN RESERVA";

  return (
    <>
      <section className="panel wide" ref={topRef}>
        <span className="section-kicker">COBRO</span>
        <h3>Cobrar y dar de alta</h3>

        {!scanning && (
          <button
            className="primary-btn full-btn"
            onClick={() => {
              setMessage("");
              setScanning(true);
            }}
          >
            ESCANEAR QR CON LA CÁMARA
          </button>
        )}

        {scanning && <Scanner onCode={onScanned} onClose={() => setScanning(false)} />}

        <label className="field-label" htmlFor="desk-code">
          O escribe el código
        </label>
        <div className="desk-code-row">
          <input
            id="desk-code"
            type="text"
            value={codeInput}
            onChange={(e) => setCodeInput(e.target.value)}
            placeholder="SM-ABC234"
            maxLength={12}
            autoComplete="off"
            autoCapitalize="characters"
            onKeyDown={(e) => e.key === "Enter" && void lookup(codeInput)}
          />
          <button className="secondary-btn" disabled={busy} onClick={() => void lookup(codeInput)}>
            BUSCAR
          </button>
        </div>

        {message && <p role="status">{message}</p>}

        {found && (
          <div className={banned ? "found-card banned" : "found-card"}>
            <div className="found-head">
              <b className="prereg-code">{found.code}</b>
              <strong>{found.gamer_tag}</strong>
              <small>{found.full_name}</small>
            </div>

            <div className="chip-list">
              <span className="chip">{statusChip(found)}</span>
              {found.tournament_banned && <span className="ban-tag">BANEADO DEL TORNEO</span>}
              {found.site_banned && <span className="ban-tag">BANEADO DE LA PÁGINA</span>}
            </div>

            {banned &&
              userBans.map((b) => (
                <div className="ban-line" key={b.ban_id}>
                  <span>
                    {b.scope === "site" ? "Toda la página" : "Este torneo"}
                    {b.reason ? ` · ${b.reason}` : ""}
                  </span>
                  {b.can_unban ? (
                    <button className="mini-btn" disabled={busy} onClick={() => void unban(b)}>
                      LEVANTAR BANEO
                    </button>
                  ) : (
                    <small>Solo quien lo puso o el dueño puede levantarlo</small>
                  )}
                </div>
              ))}

            {!banned && !found.enrolled && !open && (
              <div className="notice">
                Las inscripciones de este torneo están cerradas, así que no se puede dar de alta.
              </div>
            )}

            {!banned && !found.enrolled && open && (
              <div className="pay-box">
                <select
                  value={method}
                  disabled={busy}
                  aria-label="Método de pago"
                  onChange={(e) => setMethod(e.target.value)}
                >
                  <option value="cash">Efectivo</option>
                  <option value="transfer">Transferencia</option>
                  <option value="free">Sin costo</option>
                </select>
                <input
                  type="text"
                  inputMode="decimal"
                  value={method === "free" ? "0" : amount}
                  disabled={busy || method === "free"}
                  aria-label="Monto cobrado"
                  maxLength={8}
                  onChange={(e) => setAmount(e.target.value)}
                />
                <button className="primary-btn full-btn" disabled={busy} onClick={() => void enroll()}>
                  {busy ? "UN MOMENTO..." : "COBRAR Y DAR DE ALTA"}
                </button>
                {found.pre_status === "rejected" && (
                  <button className="secondary-btn full-btn" disabled={busy} onClick={() => void restore()}>
                    RESTAURAR SOLICITUD
                  </button>
                )}
              </div>
            )}

            {!banned && (
              <details className="finished-list">
                <summary>Banear a esta persona</summary>
                <label className="field-label" htmlFor="ban-reason">
                  Motivo (opcional, solo lo ve el staff)
                </label>
                <input
                  id="ban-reason"
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  maxLength={200}
                  disabled={busy}
                />
                <button className="secondary-btn full-btn" disabled={busy} onClick={() => void ban(false)}>
                  BANEAR DE ESTE TORNEO
                </button>
                {isOwner && (
                  <button className="secondary-btn full-btn" disabled={busy} onClick={() => void ban(true)}>
                    BANEAR DE TODA LA PÁGINA
                  </button>
                )}
              </details>
            )}
          </div>
        )}
      </section>

      <section className="panel wide">
        <span className="section-kicker">BANEOS</span>
        <h3>{bans.length} activos</h3>
        {bans.length === 0 && <p className="empty">No hay baneos activos en este torneo.</p>}
        {bans.map((b) => (
          <div className="prereg-row" key={b.ban_id}>
            <div className="prereg-info">
              <b className="prereg-code">{b.code}</b>
              <strong>{b.gamer_tag}</strong>
              <small>
                {b.scope === "site" ? "Toda la página" : "Este torneo"}
                {b.reason ? ` · ${b.reason}` : ""}
                {b.banned_by_email ? ` · por ${b.banned_by_email}` : ""}
              </small>
            </div>
            {b.can_unban ? (
              <button className="secondary-btn" disabled={busy} onClick={() => void unban(b)}>
                LEVANTAR BANEO
              </button>
            ) : (
              <span className="badge-status">SOLO QUIEN LO PUSO O EL DUEÑO</span>
            )}
          </div>
        ))}
      </section>
    </>
  );
}