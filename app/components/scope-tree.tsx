"use client";

import { useState } from "react";
import type { ScopeTreeProject } from "@/lib/personal-tokens";

type Dir = ScopeTreeProject["directories"][number];

// Ticking a directory ticks everything under it (and unticking clears it);
// ticking a project ticks all of its directories. What is submitted is the
// smallest equivalent set: a whole project when its own box is ticked,
// otherwise the topmost ticked directories (their subtrees come with them).

const pKey = (id: string) => `p:${id}`;
const dKey = (id: string) => `d:${id}`;

function descendants(project: ScopeTreeProject, dirId: string): string[] {
  const out: string[] = [];
  const walk = (id: string) => {
    for (const d of project.directories) {
      if (d.parentId === id) {
        out.push(d.id);
        walk(d.id);
      }
    }
  };
  walk(dirId);
  return out;
}

function Box({
  checked,
  indeterminate,
  onChange,
  label,
}: {
  checked: boolean;
  indeterminate: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <input
      type="checkbox"
      checked={checked}
      aria-label={label}
      ref={(el) => {
        if (el) el.indeterminate = indeterminate;
      }}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}

export function ScopeTree({ projects }: { projects: ScopeTreeProject[] }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());

  const set = (keys: string[], on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      for (const k of keys) {
        if (on) next.add(k);
        else next.delete(k);
      }
      return next;
    });

  // Unticking anything inside a ticked project means the project is no
  // longer wholly ticked.
  const clearProject = (project: ScopeTreeProject, keys: string[]) =>
    setPicked((prev) => {
      const next = new Set(prev);
      for (const k of keys) next.delete(k);
      next.delete(pKey(project.id));
      return next;
    });

  function DirNode({ dir, project }: { dir: Dir; project: ScopeTreeProject }) {
    const below = descendants(project, dir.id);
    const children = project.directories.filter((d) => d.parentId === dir.id);
    const pages = project.pages.filter((p) => p.directoryId === dir.id);
    const checked = picked.has(dKey(dir.id));
    const someBelow = below.some((id) => picked.has(dKey(id)));
    const allBelow = below.every((id) => picked.has(dKey(id)));
    const box = (
      <Box
        label={`Limit to ${dir.name}`}
        checked={checked && allBelow}
        indeterminate={someBelow && !(checked && allBelow)}
        onChange={(on) => {
          const keys = [dKey(dir.id), ...below.map(dKey)];
          if (on) set(keys, true);
          else clearProject(project, keys);
        }}
      />
    );
    const name = <span className="truncate">{dir.name}</span>;
    if (children.length === 0 && pages.length === 0) {
      return (
        <div className="scope-item">
          {box}
          <div className="scope-row">{name}</div>
        </div>
      );
    }
    return (
      <div className="scope-item">
        {box}
        <details className="scope-node">
          <summary className="scope-row">{name}</summary>
          <div className="scope-children">
            {children.map((c) => (
              <DirNode key={c.id} dir={c} project={project} />
            ))}
            {pages.map((p, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: titles can repeat
              <p key={i} className="scope-page">
                {p.title}
              </p>
            ))}
          </div>
        </details>
      </div>
    );
  }

  // The smallest set that says the same thing, submitted as plain form
  // fields so the server actions read them like before.
  const submitted: { name: string; value: string }[] = [];
  for (const project of projects) {
    if (picked.has(pKey(project.id))) {
      submitted.push({ name: "restrict_project", value: project.id });
      continue;
    }
    for (const d of project.directories) {
      if (!picked.has(dKey(d.id))) continue;
      if (d.parentId && picked.has(dKey(d.parentId))) continue;
      submitted.push({ name: "restrict_dir", value: d.id });
    }
  }

  return (
    <div className="scope-tree">
      {submitted.map((s) => (
        <input key={s.value} type="hidden" name={s.name} value={s.value} />
      ))}
      {projects.map((project) => {
        const roots = project.directories.filter((d) => !d.parentId);
        const rootPages = project.pages.filter((p) => !p.directoryId);
        const all = project.directories.map((d) => dKey(d.id));
        const checked = picked.has(pKey(project.id));
        const someBelow = all.some((k) => picked.has(k));
        return (
          <div key={project.id} className="scope-item">
            <Box
              label={`Limit to ${project.name}`}
              checked={checked}
              indeterminate={!checked && someBelow}
              onChange={(on) => {
                const keys = [pKey(project.id), ...all];
                if (on) set(keys, true);
                else clearProject(project, keys);
              }}
            />
            <details className="scope-node">
              <summary className="scope-row font-medium">
                <span className="truncate">{project.name}</span>
              </summary>
              <div className="scope-children">
                {roots.map((d) => (
                  <DirNode key={d.id} dir={d} project={project} />
                ))}
                {rootPages.map((p, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: titles can repeat
                  <p key={i} className="scope-page">
                    {p.title}
                  </p>
                ))}
                {project.morePages ? (
                  <p className="scope-page">
                    and {project.morePages} more pages
                  </p>
                ) : null}
                {roots.length === 0 && rootPages.length === 0 ? (
                  <p className="scope-page">Empty project</p>
                ) : null}
              </div>
            </details>
          </div>
        );
      })}
    </div>
  );
}
