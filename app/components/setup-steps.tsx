// One client's connection steps (lib/mcp/setup-snippets.ts): numbered prose,
// labelled values to paste into a form, and a code block only where there is
// real code. Rendered on the Agents page and inside /connect's prose.

import type { SetupClient } from "@/lib/mcp/setup-snippets";
import { CopyButton } from "./copy-button";

// `**Settings → Connectors**` → a bold button or menu name;
// `[label](https://…)` → a link that opens in a new tab. A marked-up part is
// its own key; no step repeats one.
function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\*\*.+?\*\*|\[[^\]]+\]\([^)]+\))/).map((part) => {
        const bold = part.match(/^\*\*(.+)\*\*$/);
        const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
        if (bold)
          return (
            <strong key={part} className="font-semibold text-ink">
              {bold[1]}
            </strong>
          );
        if (link)
          return (
            <a
              key={part}
              href={link[2]}
              target="_blank"
              rel="noreferrer"
              className="pencil-link"
            >
              {link[1]}
            </a>
          );
        return part;
      })}
    </>
  );
}

export function SetupSteps({ client }: { client: SetupClient }) {
  return (
    <div className="setup-steps">
      {client.intro ? <p className="setup-intro">{client.intro}</p> : null}
      <ol className="setup-list">
        {client.steps.map((step) => (
          <li key={step.text}>
            <p>
              <Rich text={step.text} />
            </p>
            {step.fields ? (
              <dl className="setup-fields">
                {step.fields.map((f) => (
                  <div key={f.label}>
                    <dt>{f.label}</dt>
                    <dd>
                      <span className="min-w-0 break-all font-mono">
                        {f.value}
                      </span>
                      <CopyButton
                        text={f.value}
                        label={`Copy ${f.label.toLowerCase()}`}
                        trackAs={{
                          event: "copy_setup_snippet",
                          params: { client: client.name, field: f.label },
                        }}
                      />
                    </dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {step.message ? (
              <div className="relative mt-2.5">
                <blockquote className="setup-message">
                  {step.message}
                </blockquote>
                <span className="absolute top-2.5 right-3">
                  <CopyButton
                    text={step.message}
                    label="Copy message"
                    trackAs={{
                      event: "copy_setup_snippet",
                      params: { client: client.name },
                    }}
                  />
                </span>
              </div>
            ) : null}
            {step.code ? (
              <div className="relative mt-2.5">
                <pre className="setup-code">
                  <code>{step.code}</code>
                </pre>
                <span className="absolute top-2.5 right-3">
                  <CopyButton
                    text={step.code}
                    label="Copy"
                    trackAs={{
                      event: "copy_setup_snippet",
                      params: { client: client.name },
                    }}
                  />
                </span>
              </div>
            ) : null}
          </li>
        ))}
      </ol>
      {client.note ? <p className="setup-note">{client.note}</p> : null}
    </div>
  );
}
