import { useT } from "../i18n";

interface Props {
  flags: number;
  changed: boolean;
  version: number;
  onToggle: (bit: number) => void;
}

const FLAG_BITS: Array<[string, number, string, string]> = [
  ["CF", 0, "acarreo", "carry"],
  ["PF", 2, "paridad", "parity"],
  ["AF", 4, "acarreo auxiliar", "auxiliary carry"],
  ["ZF", 6, "cero", "zero"],
  ["SF", 7, "signo", "sign"],
  ["TF", 8, "trampa", "trap"],
  ["IF", 9, "interrupciones", "interrupt enable"],
  ["DF", 10, "dirección", "direction"],
  ["OF", 11, "desbordamiento", "overflow"],
];

export function Flags({ flags, changed, version, onToggle }: Props) {
  const t = useT();
  return (
    <div className="em-panel em-flags" key={changed ? `f-${version}` : "f"}>
      <div className="em-panel-head">
        <h2>{t("Banderas", "Flags")}</h2>
        <span className="em-muted">{`FLAGS=${flags.toString(16).toUpperCase().padStart(4, "0")}`}</span>
      </div>
      <div className={`em-flag-row${changed ? " em-flash" : ""}`}>
        {FLAG_BITS.map(([name, bit, es, en]) => {
          const on = (flags >> bit) & 1;
          return (
            <button
              type="button"
              key={name}
              className={`em-flag${on ? " em-flag-on" : ""}`}
              aria-pressed={on === 1}
              title={`${name}: ${t(es, en)} (bit ${bit})`}
              onClick={() => onToggle(bit)}
            >
              <span>{name}</span>
              <b>{on}</b>
            </button>
          );
        })}
      </div>
    </div>
  );
}
