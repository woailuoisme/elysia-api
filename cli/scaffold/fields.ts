import { camelCase, snakeCase } from 'es-toolkit';

export type FieldKind = 'text' | 'int' | 'boolean' | 'timestamp' | 'uuid';

export interface ParsedFieldSpec {
  name: string;
  columnName: string;
  kind: FieldKind;
  required: boolean;
  unique: boolean;
  defaultValue?: string;
  drizzleDef: string;
  typeboxCreate: string;
  typeboxUpdate: string;
  typeboxResource: string;
  sampleValue: string;
}

const VALID_KINDS = new Set<FieldKind>(['text', 'int', 'boolean', 'timestamp', 'uuid']);

function toDrizzleDef(columnName: string, kind: FieldKind, required: boolean, unique: boolean, def?: string): string {
  const base =
    kind === 'int'
      ? `integer('${columnName}')`
      : kind === 'boolean'
        ? `boolean('${columnName}')`
        : kind === 'timestamp'
          ? `timestamp('${columnName}', { withTimezone: true })`
          : kind === 'uuid'
            ? `uuid('${columnName}')`
            : `text('${columnName}')`;
  const parts = [base];
  if (required) {
    parts.push('notNull()');
  }
  if (unique) {
    parts.push('unique()');
  }
  if (def !== undefined) {
    if (kind === 'boolean' || kind === 'int') {
      parts.push(`default(${def})`);
    } else {
      parts.push(`default('${def.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}')`);
    }
  }
  return parts.join('.');
}

function toTypebox(
  kind: FieldKind,
  required: boolean,
): { create: string; update: string; resource: string; sample: string } {
  const base =
    kind === 'int'
      ? 't.Integer()'
      : kind === 'boolean'
        ? 't.Boolean()'
        : kind === 'timestamp'
          ? "t.String({ format: 'date-time' })"
          : kind === 'uuid'
            ? "t.String({ format: 'uuid' })"
            : 't.String({ minLength: 1 })';
  const sample =
    kind === 'int'
      ? '1'
      : kind === 'boolean'
        ? 'true'
        : kind === 'timestamp'
          ? `'${new Date().toISOString()}'`
          : kind === 'uuid'
            ? `'019572d4-a6c8-78b1-8cf0-281b94c032a1'`
            : `'sample'`;
  if (required) {
    return {
      create: base,
      update: `t.Optional(${base})`,
      resource: base,
      sample,
    };
  }
  return {
    create: `t.Optional(t.Nullable(${base}))`,
    update: `t.Optional(t.Nullable(${base}))`,
    resource: `t.Nullable(${base})`,
    sample,
  };
}

/**
 * 解析字段简写语法，例如:
 * `title:text!,slug:text!:unique,published:boolean=false,summary:text?,views:int=0`
 */
export function parseFieldSpecs(rawSpecs: string): ParsedFieldSpec[] {
  const tokens = rawSpecs
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  if (tokens.length === 0) {
    throw new Error('At least one field specification is required');
  }

  return tokens.map((token) => {
    const parts = token.split(':');
    const rawName = parts[0]?.trim();
    const rawTypeAndMod = parts[1]?.trim();
    const modifiers = parts.slice(2).map((m) => m.trim().toLowerCase());

    if (!rawName || !rawTypeAndMod) {
      throw new Error(`Invalid field spec "${token}". Expected format: name:type[!?][=default][:unique]`);
    }

    const eqIndex = rawTypeAndMod.indexOf('=');
    const defaultValue = eqIndex >= 0 ? rawTypeAndMod.slice(eqIndex + 1).trim() : undefined;
    const typeWithFlag = eqIndex >= 0 ? rawTypeAndMod.slice(0, eqIndex).trim() : rawTypeAndMod;
    const hasRequiredFlag = typeWithFlag.endsWith('!');
    const hasOptionalFlag = typeWithFlag.endsWith('?');
    const kind = typeWithFlag.replace(/[!?]$/u, '').toLowerCase() as FieldKind;

    if (!VALID_KINDS.has(kind)) {
      throw new Error(`Unsupported field type "${kind}" in "${token}". Supported: ${[...VALID_KINDS].join(', ')}`);
    }

    const required = hasRequiredFlag || (!hasOptionalFlag && defaultValue !== undefined);
    const unique = modifiers.includes('unique');
    const name = camelCase(rawName);
    const columnName = snakeCase(rawName);
    const tb = toTypebox(kind, required);

    return {
      name,
      columnName,
      kind,
      required,
      unique,
      defaultValue,
      drizzleDef: toDrizzleDef(columnName, kind, required, unique, defaultValue),
      typeboxCreate: tb.create,
      typeboxUpdate: tb.update,
      typeboxResource: tb.resource,
      sampleValue: tb.sample,
    };
  });
}
