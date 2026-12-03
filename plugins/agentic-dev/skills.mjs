// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
export function readSkill(directory, id) {
  const path = join(directory, id, 'SKILL.md');
  const source = readFileSync(path, 'utf8');
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) throw new Error(`Missing frontmatter: ${path}`);
  const name = match[1].match(/^name:\s*([a-z0-9-]+)\s*$/m)?.[1];
  const description = match[1].match(/^description:[ \t]*(.+)$/m)?.[1];
  if (name !== id || !description || /^[|>]/.test(description)) {
    throw new Error(`Unsupported skill metadata in ${path}`);
  }
  return { id, name, description: description.replace(/^(['"])(.*)\1$/, '$2'), path, content: match[2] };
}
export async function registerSkills(ctx, Skill, directory, ids) {
  const skills = ids.map(id => readSkill(directory, id));
  return ctx.skill.transform(editor => {
    for (const skill of skills) {
      if (editor.get(skill.id)) continue; // existing user skills take precedence
      editor.add({
        ...skill,
        id: Skill.ID.make(skill.id),
        name: Skill.Name.make(skill.name),
        path: Skill.Info.fields.path.make(skill.path),
      });
    }
  });
}
