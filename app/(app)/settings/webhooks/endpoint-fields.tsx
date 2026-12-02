import { WEBHOOK_EVENT_LABELS } from "./events";

// The editable part of an endpoint, shared by the add and edit forms. Omit
// `events` for the add form's "everything checked" start.
export function EndpointFields({
  projects,
  url,
  urlKey,
  events,
  chosenProjects,
}: {
  projects: { id: string; name: string }[];
  url: string;
  urlKey: string;
  events?: string[];
  chosenProjects?: string[];
}) {
  return (
    <>
      <label className="flex flex-col gap-1.5">
        <span className="text-xs font-semibold text-faint">Endpoint URL</span>
        <input
          // Re-keyed per result: React resets the form after an action.
          key={urlKey}
          defaultValue={url}
          name="url"
          type="url"
          required
          placeholder="https://example.com/offprint-webhook"
          autoComplete="off"
          spellCheck={false}
          className="ruled-input w-full"
        />
      </label>

      <fieldset className="flex flex-col gap-1.5">
        <legend className="text-xs font-semibold text-faint">Events</legend>
        <p className="text-sm text-faint">
          Choose the events to send. At least one is required.
        </p>
        <div className="mt-1.5 flex flex-col gap-2 border-l border-rule pl-4 text-sm">
          {WEBHOOK_EVENT_LABELS.map((e) => (
            <label key={e.type} className="flex items-center gap-2">
              <input
                type="checkbox"
                name="events"
                value={e.type}
                defaultChecked={!events || events.includes(e.type)}
              />
              {e.label}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-1.5">
        <legend className="text-xs font-semibold text-faint">Projects</legend>
        <p className="text-sm text-faint">
          Choose the projects to receive the events from.
        </p>
        <div className="mt-1.5 flex max-h-44 flex-col gap-2 overflow-y-auto border-l border-rule pl-4 text-sm">
          {projects.map((p) => (
            <label key={p.id} className="flex items-center gap-2">
              <input
                type="checkbox"
                name="project_ids"
                value={p.id}
                defaultChecked={chosenProjects?.includes(p.id)}
              />
              {p.name}
            </label>
          ))}
        </div>
      </fieldset>
    </>
  );
}
