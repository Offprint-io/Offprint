// Exercises the MCP tool surface against a running dev server.
// Usage: DEV_MCP_TOKEN=<token from mint-dev-token.mjs> node scripts/e2e-tools.mjs
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";

const origin = process.argv[2] || "http://localhost:3000";
const token = process.env.DEV_MCP_TOKEN;
if (!token) {
  console.error("Set DEV_MCP_TOKEN");
  process.exit(1);
}

const client = new Client({ name: "offprint-e2e", version: "1.0.0" });
await client.connect(
  new StreamableHTTPClientTransport(new URL("/mcp", `${origin}/`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }),
);

const call = async (name, args) => {
  const res = await client.callTool({ name, arguments: args });
  const parsed = JSON.parse(res.content[0].text);
  return { parsed, isError: res.isError ?? false };
};
const check = (label, cond, detail) => {
  console.log(
    `${cond ? "PASS" : "FAIL"}  ${label}${cond ? "" : ` — ${JSON.stringify(detail)}`}`,
  );
  if (!cond) process.exitCode = 1;
};

const md =
  "# E2E Doc\n\nIntro text.\n\n## Alpha\n\nalpha body\n\n## Beta\n\nbeta body\n";
const pub = await call("publish_document", {
  title: "E2E Doc",
  markdown: md,
  session_id: "e2e-session",
});
check(
  "publish returns both urls",
  !pub.isError && pub.parsed.url && pub.parsed.stable_url,
  pub,
);
const docId = pub.parsed.document_id;

const dedup = await call("update_document", {
  document_id: docId,
  markdown: md,
});
check("identical content dedups", dedup.parsed.deduped === true, dedup);

const upd = await call("update_document", {
  document_id: docId,
  markdown: `${md}\nMore.\n`,
  expected_revision: 1,
  change_note: "e2e edit",
});
check("update writes revision 2", upd.parsed.revision === 2, upd);

const conflict = await call("update_document", {
  document_id: docId,
  markdown: "clobber",
  expected_revision: 1,
});
check(
  "stale expected_revision → revision_conflict",
  conflict.isError &&
    conflict.parsed.error === "revision_conflict" &&
    conflict.parsed.current_revision === 2,
  conflict,
);

const section = await call("get_document", {
  document_id: docId,
  section: "Alpha",
});
check(
  "section read returns only that section",
  section.parsed.content.includes("alpha body") &&
    !section.parsed.content.includes("beta body"),
  section,
);

const missing = await call("get_document", {
  document_id: docId,
  section: "Nope",
});
check(
  "unknown section error lists available sections",
  missing.isError && missing.parsed.message.includes("## Alpha"),
  missing,
);

const list = await call("list_documents", { query: "E2E" });
check(
  "list includes doc with your_role",
  list.parsed.documents.some((d) => d.id === docId && d.your_role === "owner"),
  list,
);

const collab = await call("list_collaborators", { document_id: docId });
check(
  "collaborators shows owner",
  collab.parsed.members.some((m) => m.role === "owner"),
  collab,
);

const bySlug = await call("get_document", { slug: pub.parsed.slug });
check("slug resolution works", bySlug.parsed.revision === 2, bySlug);

const del = await call("delete_document", { document_id: docId });
check("delete succeeds", del.parsed.deleted === true, del);

const afterDelete = await call("get_document", { document_id: docId });
check(
  "deleted doc reads not_found",
  afterDelete.isError && afterDelete.parsed.error === "not_found",
  afterDelete,
);

// --- Projects layer ---
// Fixed name so repeated runs resolve the same project instead of exhausting
// the per-user project quota.
const projName = "E2E Project";
const created = await call("create_project", { name: projName });
check(
  "create_project succeeds or already exists",
  !created.isError || created.parsed.message.includes("already"),
  created,
);

const dir = await call("create_directory", {
  project: projName,
  path: "research/notes",
});
check(
  "create_directory creates nested path",
  dir.parsed.path === "research/notes",
  dir,
);

const filed = await call("publish_document", {
  title: "E2E Filed Doc",
  markdown: "# Filed\n\nBody.\n",
  project: projName,
  directory_path: "research/notes",
  session_id: "e2e-session",
});
check(
  "publish into project/directory",
  !filed.isError &&
    filed.parsed.project === projName &&
    filed.parsed.directory_path === "research/notes",
  filed,
);

const projList = await call("list_projects", {});
check(
  "list_projects shows Default and the e2e project",
  projList.parsed.projects.some((p) => p.is_default) &&
    projList.parsed.projects.some((p) => p.name === projName),
  projList,
);

const tree = await call("get_project", { project: projName });
check(
  "get_project tree contains the filed doc",
  JSON.stringify(tree.parsed).includes(filed.parsed.document_id),
  tree,
);

const moved = await call("move_document", {
  document_id: filed.parsed.document_id,
});
check(
  "move_document lands in Default root",
  moved.parsed.moved === true &&
    moved.parsed.project === "Default" &&
    moved.parsed.directory_path === null,
  moved,
);

const filtered = await call("list_documents", { project: projName });
check(
  "project filter excludes the moved doc",
  !filtered.parsed.documents.some((d) => d.id === filed.parsed.document_id),
  filtered,
);

await call("delete_document", { document_id: filed.parsed.document_id });

await client.close();
console.log("done");
