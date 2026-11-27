import { parseDocument, stringify } from 'yaml';
import { canonicalForm, detectCycle, proxyReferenceProblem } from './merge';

export interface YamlInput { source: string; content: string }
export interface YamlConflict { field: string; sources: string[]; problem: string }
type Mapping = Record<string, unknown>;

function mapping(value: unknown): value is Mapping {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isProxyProfile(data: unknown): boolean {
  return mapping(data) && (Array.isArray(data.proxies) || mapping(data['proxy-providers'])) &&
    Array.isArray(data['proxy-groups']) && Array.isArray(data.rules);
}

function combineGroupMembers(current: unknown, incoming: Mapping): Mapping | undefined {
  if (!mapping(current)) return;
  const { proxies: original, ...config } = current;
  const { proxies: extra, ...incomingConfig } = incoming;
  if (!Array.isArray(original) || !Array.isArray(extra) ||
      ![...original, ...extra].every(member => typeof member === 'string') ||
      canonicalForm(config) !== canonicalForm(incomingConfig)) return;
  return { ...current, proxies: [...new Set([...original, ...extra])] };
}

function isMatchRule(rule: string): boolean {
  return rule.split(',', 1)[0].trim() === 'MATCH';
}

/** Check names and routing that can change when independent profiles become one. */
function finalizeProxyProfile(config: Mapping, sources: string[], conflicts: YamlConflict[]) {
  for (const key of ['proxies', 'proxy-groups']) {
    const entries = config[key];
    if (Array.isArray(entries) && entries.some(item => !mapping(item) || typeof item.name !== 'string' || !item.name.trim() || typeof item.type !== 'string')) {
      conflicts.push({ field: key, sources, problem: 'Every proxy and group needs a name and type' });
    }
  }
  const rules = config.rules as unknown[];
  if (!rules.every(rule => typeof rule === 'string')) {
    conflicts.push({ field: 'rules', sources, problem: 'Routing rules must be strings' });
    return;
  }
  const matches = rules.filter(isMatchRule);
  if (new Set(matches.map(rule => rule.split(',').map(token => token.trim()).join(','))).size > 1) {
    conflicts.push({ field: 'rules.MATCH', sources, problem: 'Different fallback routing rules' });
  } else if (matches.length) {
    config.rules = [...rules.filter(rule => !isMatchRule(rule)), matches[0]];
  }
  if (conflicts.length) return;

  const problem = proxyReferenceProblem(config, true);
  if (problem) {
    conflicts.push({ field: '$', sources, problem });
    return;
  }
  const groups = config['proxy-groups'] as Mapping[];
  const cycle = detectCycle(groups.map(group => ({
    outputName: String(group.name),
    uses: Array.isArray(group.proxies) ? group.proxies.filter(reference => typeof reference === 'string') : [],
  })));
  if (cycle) conflicts.push({ field: 'proxy-groups', sources, problem: 'Proxy group loop: ' + cycle.join(' → ') });
}

/** Preview and publish share this merge. Conflict reports show field names and sources. */
export function mergeSelectedYaml(inputs: YamlInput[]): { content?: string; conflicts: YamlConflict[] } {
  const conflicts: YamlConflict[] = [];
  const fieldSources = new Map<string, Set<string>>();
  const problems = new Map<string, string>();
  const result: Mapping = Object.create(null);
  const documents: Array<{ source: string; data: unknown }> = [];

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
              if (proxyProfile && keys.length === 1 && key === 'proxy-groups') {
                const index = items.findIndex(existing => mapping(existing) && existing.name === item.name);
                const combined = combineGroupMembers(items[index], item);
                if (combined) {
                  seen.delete(canonicalForm(items[index]));
                  items[index] = combined;
                  seen.add(canonicalForm(combined));
                  continue;
                }
              }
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
    documents.push({ source, data });
  }

  const proxyProfile = documents.length > 0 && documents.every(document => isProxyProfile(document.data));
  for (const { source, data } of documents) mergeMap(result, { root: data }, [], source);
  for (const [field, problem] of problems) {
    conflicts.push({ field, problem, sources: [...fieldSources.get(field)!] });
  }
  if (proxyProfile && !conflicts.length) finalizeProxyProfile(result.root as Mapping, documents.map(document => document.source), conflicts);
  if (conflicts.length) return { conflicts };
  return { content: stringify(result.root, { aliasDuplicateObjects: false, lineWidth: 0 }), conflicts };
}
