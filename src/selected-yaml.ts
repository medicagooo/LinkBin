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

/** Preview and publish share this merge. Conflict reports show field names and sources. */
export function mergeSelectedYaml(inputs: YamlInput[]): { content?: string; conflicts: YamlConflict[] } {
  const conflicts: YamlConflict[] = [];
  const fieldSources = new Map<string, Set<string>>();
  const problems = new Map<string, string>();
  const result: Mapping = Object.create(null);

  function observe(field: string, source: string) {
    const sources = fieldSources.get(field) ?? new Set<string>();
    sources.add(source);
    fieldSources.set(field, sources);
  }

  function mergeMap(target: Mapping, incoming: Mapping, keys: string[], source: string) {
    for (const [key, value] of Object.entries(incoming)) {
      const path = [...keys, key];
      const field = path.slice(1).map(key => '[' + JSON.stringify(key) + ']').join('') || '$';
      const previous = target[key];
      const hasKey = Object.hasOwn(target, key);
      observe(field, source);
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
          if (mapping(item) && typeof item.name === 'string') {
            const entry = field + '[name=' + JSON.stringify(item.name) + ']';
            const duplicateName = fieldSources.has(entry);
            observe(entry, source);
            if (duplicateName && !seen.has(fingerprint)) {
              problems.set(entry, 'Same name, different contents');
              continue;
            }
          }
          if (!seen.has(fingerprint)) {
            seen.add(fingerprint);
            items.push(item);
          }
        }
      } else if (!hasKey) {
        target[key] = value;
      } else if (canonicalForm(previous) !== canonicalForm(value)) {
        problems.set(field, 'Incompatible field values');
      }
    }
  }

  for (const { source, content } of inputs) {
    let data: unknown;
    try {
      const document = parseDocument(content, { stringKeys: true, intAsBigInt: true });
      const issue = document.errors[0] ?? document.warnings[0];
      if (issue || document.contents === null) {
        conflicts.push({ field: '$', sources: [source], problem: issue ? 'Invalid or unsupported YAML (' + issue.code + ')' : 'Empty YAML document' });
        continue;
      }
      data = document.toJS({ maxAliasCount: 100 });
      canonicalForm(data);
    } catch {
      conflicts.push({ field: '$', sources: [source], problem: 'YAML contains an unsupported or recursive value' });
      continue;
    }
    mergeMap(result, { root: data }, [], source);
  }

  for (const [field, problem] of problems) {
    conflicts.push({ field, problem, sources: [...fieldSources.get(field)!] });
  }
  if (conflicts.length) return { conflicts };
  return { content: stringify(result.root, { aliasDuplicateObjects: false, lineWidth: 0 }), conflicts };
}
