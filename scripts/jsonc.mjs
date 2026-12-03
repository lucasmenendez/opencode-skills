// SPDX-License-Identifier: AGPL-3.0-or-later
function skipTrivia(source, start) {
  let i = start;
  for (;;) {
    while (/\s/.test(source[i] ?? '')) i++;
    if (source.startsWith('//', i)) {
      i = source.indexOf('\n', i + 2);
      if (i < 0) return source.length;
      i++;
      continue;
    }
    if (source.startsWith('/*', i)) {
      const end = source.indexOf('*/', i + 2);
      if (end < 0) throw new Error('Unterminated JSONC block comment');
      i = end + 2;
      continue;
    }
    return i;
  }
}
function stringEnd(source, start) {
  let escaped = false;
  for (let i = start + 1; i < source.length; i++) {
    if (escaped) escaped = false;
    else if (source[i] === '\\') escaped = true;
    else if (source[i] === '"') return i + 1;
  }
  throw new Error('Unterminated JSON string');
}
function parseValue(source, start) {
  const i = skipTrivia(source, start), token = source[i];
  if (token === '"') return {type:'string', start:i, end:stringEnd(source, i), value:JSON.parse(source.slice(i, stringEnd(source, i)))};
  if (token === '[') {
    const items = [];
    let cursor = skipTrivia(source, i + 1), trailingComma = false;
    if (source[cursor] === ']') return {type:'array', start:i, end:cursor + 1, items, trailingComma};
    for (;;) {
      const node = parseValue(source, cursor);
      items.push(node);
      cursor = skipTrivia(source, node.end);
      if (source[cursor] === ']') return {type:'array', start:i, end:cursor + 1, items, trailingComma};
      if (source[cursor] !== ',') throw new Error(`Expected ',' or ']' at JSONC offset ${cursor}`);
      cursor = skipTrivia(source, cursor + 1);
      if (source[cursor] === ']') return {type:'array', start:i, end:cursor + 1, items, trailingComma:true};
      trailingComma = false;
    }
  }
  if (token === '{') {
    const properties = [];
    let cursor = skipTrivia(source, i + 1);
    if (source[cursor] === '}') return {type:'object', start:i, end:cursor + 1, properties};
    for (;;) {
      if (source[cursor] !== '"') throw new Error(`Expected quoted object key at JSONC offset ${cursor}`);
      const keyEnd = stringEnd(source, cursor), key = JSON.parse(source.slice(cursor, keyEnd));
      const colon = skipTrivia(source, keyEnd);
      if (source[colon] !== ':') throw new Error(`Expected ':' at JSONC offset ${colon}`);
      const value = parseValue(source, colon + 1);
      properties.push({key, value, start:cursor, end:value.end});
      cursor = skipTrivia(source, value.end);
      if (source[cursor] === '}') return {type:'object', start:i, end:cursor + 1, properties};
      if (source[cursor] !== ',') throw new Error(`Expected ',' or '}' at JSONC offset ${cursor}`);
      cursor = skipTrivia(source, cursor + 1);
      if (source[cursor] === '}') return {type:'object', start:i, end:cursor + 1, properties};
    }
  }
  if (token === undefined) throw new Error('Unexpected end of JSONC input');
  let end = i;
  while (end < source.length && !/[\s,}\]]/.test(source[end]) && !source.startsWith('//', end) && !source.startsWith('/*', end)) end++;
  if (end === i) throw new Error(`Invalid JSONC value at offset ${i}`);
  return {type:'primitive', start:i, end, value:JSON.parse(source.slice(i, end))};
}
function stripCommentsAndTrailingCommas(source) {
  let out = '', i = 0;
  while (i < source.length) {
    if (source[i] === '"') {
      const end = stringEnd(source, i); out += source.slice(i, end); i = end; continue;
    }
    if (source.startsWith('//', i)) {
      const end = source.indexOf('\n', i + 2);
      if (end < 0) { out += ' '.repeat(source.length - i); break; }
      out += ' '.repeat(end - i) + '\n'; i = end + 1; continue;
    }
    if (source.startsWith('/*', i)) {
      const end = source.indexOf('*/', i + 2);
      if (end < 0) throw new Error('Unterminated JSONC block comment');
      const part = source.slice(i, end + 2);
      out += part.replace(/[^\r\n]/g, ' '); i = end + 2; continue;
    }
    if (source[i] === ',') {
      const next = skipTrivia(source, i + 1);
      if (source[next] === '}' || source[next] === ']') { out += ' '; i++; continue; }
    }
    out += source[i++];
  }
  return out;
}
export function parseJSONC(source) {
  const clean = stripCommentsAndTrailingCommas(source);
  const value = JSON.parse(clean);
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('OpenCode config must be a JSON object');
  return {value, ast:parseValue(source, 0)};
}
function encode(value) { return JSON.stringify(value); }
function indentation(source, at) {
  const line = source.lastIndexOf('\n', at - 1) + 1;
  return (source.slice(line, at).match(/^\s*/) ?? [''])[0];
}
function addRootArray(source, root, key, value) {
  const member = root.properties.find(p => p.key === key);
  if (member) {
    if (member.value.type !== 'array') throw new Error(`Config '${key}' must be an array`);
    if (member.value.items.some(node => node.value === value || JSON.stringify(semanticNode(source,node)) === JSON.stringify(value))) return source;
    const array = member.value, close = array.end - 1;
    const prefix = array.items.length && !array.trailingComma ? ',' : '';
    const baseIndent = indentation(source, array.start);
    const itemIndent = array.items.length ? indentation(source, array.items[0].start) : baseIndent + '  ';
    return source.slice(0,close) + `${prefix}\n${itemIndent}${encode(value)}\n${baseIndent}` + source.slice(close);
  }
  const close = root.end - 1;
  const hasProperties = root.properties.length > 0;
  const last = root.properties.at(-1);
  const afterLast = last ? skipTrivia(source,last.end) : -1;
  const hasTrailingComma = last && source[afterLast] === ',' && skipTrivia(source,afterLast + 1) === close;
  const baseIndent = indentation(source, root.start);
  const childIndent = root.properties.length ? indentation(source, root.properties[0].start) : baseIndent + '  ';
  return source.slice(0,close) + `${hasProperties && !hasTrailingComma ? ',' : ''}\n${childIndent}${encode(key)}: [${encode(value)}]\n${baseIndent}` + source.slice(close);
}
export function addConfigArrayEntry(source, key, value) {
  const {ast} = parseJSONC(source);
  if (ast.type !== 'object') throw new Error('OpenCode config root must be an object');
  return addRootArray(source, ast, key, value);
}
function semanticNode(source, node) {
  return JSON.parse(stripCommentsAndTrailingCommas(source.slice(node.start,node.end)));
}
export function removeConfigArrayEntry(source, key, predicate) {
  const {ast} = parseJSONC(source), member = ast.properties.find(p => p.key === key);
  if (!member) return {source, removed:[]};
  if (member.value.type !== 'array') throw new Error(`Config '${key}' must be an array`);
  const array = member.value;
  const indices = array.items.map((node,index)=>predicate(semanticNode(source,node)) ? index : -1).filter(i=>i>=0);
  if (!indices.length) return {source,removed:[]};
  let result = source;
  for (const index of indices.reverse()) {
    const node = array.items[index];
    let start=node.start, end=node.end;
    if (array.items.length > 1 && index < array.items.length - 1) {
      const next = array.items[index + 1];
      const comma = source.indexOf(',', node.end);
      if (comma < 0 || comma >= next.start) throw new Error('Invalid JSONC array separators');
      end = comma + 1;
    } else if (index > 0) {
      const previous = array.items[index - 1];
      const comma = source.indexOf(',', previous.end);
      if (comma < 0 || comma >= node.start) throw new Error('Invalid JSONC array separators');
      start = comma;
    }
    result = result.slice(0,start) + result.slice(end);
  }
  return {source:result,removed:indices.map(i=>semanticNode(source,array.items[i]))};
}
export function findConfigArrayEntries(source,key) {
  const {ast}=parseJSONC(source), member=ast.properties.find(p=>p.key===key);
  if (!member) return [];
  if (member.value.type!=='array') throw new Error(`Config '${key}' must be an array`);
  return member.value.items.map(node=>semanticNode(source,node));
}
