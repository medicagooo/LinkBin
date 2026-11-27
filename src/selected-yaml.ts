import { parseDocument, stringify } from 'yaml';
import { canonicalForm } from './merge';

export interface YamlInput { source: string; content: string }
export interface YamlConflict { field: string; sources: string[]; problem: string }
type Mapping = Record<string, unknown>;

function mapping(value: unknown): value is Mapping {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Selected-file preview and publish share this merge. Reports identify fields and sources without showing values. */
export function mergeSelectedYaml(inputs: YamlInput[]): { content?: string; conflicts: YamlConflict[] } {
  const reported = new Map<string, YamlConflict>();
  const owners = new Map<string, string>();
  const documents: Array<{ source: string; data: Mapping }> = [];

  function report(field: string, sources: string[], problem: string) {
    const key = JSON.stringify([field, problem]);
    const existing = reported.get(key);
    if (existing) existing.sources = [...new Set([...existing.sources, ...sources])];
    else reported.set(key, { field, sources: [...new Set(sources)], problem });
  }

  for (const { source, content } of inputs) {
    try {
      const document = parseDocument(content, { stringKeys: true });
      const issue = document.errors[0] ?? document.warnings[0];
      if (issue) {
        report('$', [source], 'Invalid or unsupported YAML (' + issue.code + ')');
        continue;
      }
      const data: unknown = document.toJS({ maxAliasCount: 100 });
      if (!mapping(data)) {
        report('$', [source], 'Expected one YAML mapping');
        continue;
      }
      canonicalForm(data);
      documents.push({ source, data });
    } catch {
      report('$', [source], 'YAML contains an unsupported or recursive value');
    }
  }

  function mergeMap(target: Mapping, incoming: Mapping, keys: string[], source: string) {
    for (const [key, value] of Object.entries(incoming)) {
      const path = [...keys, key];
      const field = path.map(key => '[' + JSON.stringify(key) + ']').join('');
      const previous = target[key];
      const hasKey = Object.hasOwn(target, key);
      if (mapping(value) && (!hasKey || mapping(previous))) {
        const child = hasKey ? previous as Mapping : Object.create(null) as Mapping;
        if (!hasKey) target[key] = child;
        mergeMap(child, value, path, source);
      } else if (Array.isArray(value) && (!hasKey || Array.isArray(previous))) {
        const items = hasKey ? previous as unknown[] : [];
        if (!hasKey) target[key] = items;
        const seen = new Set(items.map(canonicalForm));
        for (const item of value) {
          const fingerprint = canonicalForm(item);
          if (seen.has(fingerprint)) continue;
          if (mapping(item) && typeof item.name === 'string') {
            const entry = field + '[name=' + JSON.stringify(item.name) + ']';
            const previousSource = owners.get(entry);
            if (previousSource) {
              report(entry, [previousSource, source], 'Same name, different contents');
              continue;
            }
            owners.set(entry, source);
          }
          seen.add(fingerprint);
          items.push(item);
        }
      } else if (!hasKey) {
        target[key] = value;
      } else if (canonicalForm(previous) !== canonicalForm(value)) {
        report(field, [owners.get(field)!, source], 'Incompatible field values');
      }
      if (!hasKey) owners.set(field, source);
    }
  }

  const result: Mapping = Object.create(null);
  for (const { source, data } of documents) mergeMap(result, data, [], source);
  const conflicts = [...reported.values()];
  if (conflicts.length) return { conflicts };
  return { content: stringify(result, { aliasDuplicateObjects: false, lineWidth: 0 }), conflicts };
}
