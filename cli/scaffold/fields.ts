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
}

const VALID_KINDS = new Set<FieldKind>(['text', 'int', 'boolean', 'timestamp', 'uuid']);

function validateAndFormatDefault(kind: FieldKind, def: string, token: string): string {
  if (kind === 'int') {
    if (!/^-?\d+$/u.test(def)) {
      throw new Error(`Invalid integer default "${def}" in "${token}"`);
    }
    return `default(${def})`;
  }
  if (kind === 'boolean') {
    if (def !== 'true' && def !== 'false') {
      throw new Error(`Invalid boolean default "${def}" in "${token}". Expected true or false`);
    }
    return `default(${def})`;
  }
  if (kind === 'timestamp' && def === 'now()') {
    return 'defaultNow()';
  }
  return `default('${def.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}')`;
}

function toDrizzleDef(
  columnName: string,
  kind: FieldKind,
  required: boolean,
  unique: boolean,
  def: string | undefined,
  token: string,
): string {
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
    parts.push(validateAndFormatDefault(kind, def, token));
  }
  return parts.join('.');
}

function toTypebox(
  kind: FieldKind,
  required: boolean,
  hasDefault: boolean,
): { create: string; update: string; resource: string } {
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
  if (required) {
    return {
      create: hasDefault ? `t.Optional(${base})` : base,
      update: `t.Optional(${base})`,
      resource: base,
    };
  }
  return {
    create: `t.Optional(t.Nullable(${base}))`,
    update: `t.Optional(t.Nullable(${base}))`,
    resource: `t.Nullable(${base})`,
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
    const firstColon = token.indexOf(':');
    if (firstColon <= 0) {
      throw new Error(`Invalid field spec "${token}". Expected format: name:type[!?][=default][:unique]`);
    }
    const rawName = token.slice(0, firstColon).trim();
    let remainder = token.slice(firstColon + 1).trim();
    const unique = remainder.toLowerCase().endsWith(':unique');
    if (unique) {
      remainder = remainder.slice(0, -':unique'.length).trim();
    }

    if (!rawName || !remainder) {
      throw new Error(`Invalid field spec "${token}". Expected format: name:type[!?][=default][:unique]`);
    }

    const eqIndex = remainder.indexOf('=');
    const defaultValue = eqIndex >= 0 ? remainder.slice(eqIndex + 1).trim() : undefined;
    const typeWithFlag = eqIndex >= 0 ? remainder.slice(0, eqIndex).trim() : remainder;
    const hasRequiredFlag = typeWithFlag.endsWith('!');
    const hasOptionalFlag = typeWithFlag.endsWith('?');
    const kind = typeWithFlag.replace(/[!?]$/u, '').toLowerCase() as FieldKind;

    if (!VALID_KINDS.has(kind)) {
      throw new Error(`Unsupported field type "${kind}" in "${token}". Supported: ${[...VALID_KINDS].join(', ')}`);
    }

    const required = hasRequiredFlag || (!hasOptionalFlag && defaultValue !== undefined);
    const name = camelCase(rawName);
    const columnName = snakeCase(rawName);
    const tb = toTypebox(kind, required, defaultValue !== undefined);

    return {
      name,
      columnName,
      kind,
      required,
      unique,
      defaultValue,
      drizzleDef: toDrizzleDef(columnName, kind, required, unique, defaultValue, token),
      typeboxCreate: tb.create,
      typeboxUpdate: tb.update,
      typeboxResource: tb.resource,
    };
  });
}
