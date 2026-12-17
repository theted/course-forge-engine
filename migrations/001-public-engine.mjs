// The engine repo is public since 0.4.0, so npm ci installs it with no credentials: course CI no
// longer needs the ENGINE_DEPLOY_KEY secret or the "Engine access" step that used it.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const engine = '0.4.0';
export const summary = 'course CI installs the public engine without a deploy key: drop the "Engine access" step';

const STEP = /\n(?:[ \t]*#[^\n]*\n)*?([ \t]*)- name: Engine access\n(?:\1[ \t]+[^\n]*\n|[ \t]*\n(?=\1[ \t]+))*/;

export const migrate = async root => {
  const file = join(root, '.github/workflows/course.yml');
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  // The step, with the comment lines right above it that explain the deploy key.
  const m = STEP.exec(text);
  if (!m) return [];
  await writeFile(file, text.slice(0, m.index) + '\n' + text.slice(m.index + m[0].length));
  return ['.github/workflows/course.yml: removed the "Engine access" step (the engine is public)'];
};
