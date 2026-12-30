import { camelCase, constantCase, kebabCase, pascalCase, snakeCase } from 'es-toolkit';
import pluralize from 'pluralize';

export const SCAFFOLD_SCOPES = ['admin', 'client'] as const;
export type ScaffoldScope = (typeof SCAFFOLD_SCOPES)[number];

export interface ResourceNames {
  raw: string;
  scope: ScaffoldScope;
  pluralKebab: string;
  singularKebab: string;
  pluralCamel: string;
  singularCamel: string;
  pluralPascal: string;
  singularPascal: string;
  pluralConstant: string;
  tableSnake: string;
  tableExport: string;
  modelName: string;
  routeName: string;
  mountPath: string;
  authMacro: string;
  label: string;
}

export function parseScaffoldScope(raw?: string): ScaffoldScope {
  const scope = (raw ?? 'admin').trim().toLowerCase();
  if (scope === 'admin' || scope === 'client') {
    return scope;
  }
  throw new Error(`Invalid scope "${raw}". Expected "admin" or "client".`);
}

export function buildResourceNames(
  rawResource: string,
  customLabel?: string,
  scopeInput: ScaffoldScope = 'admin',
): ResourceNames {
  const cleaned = rawResource.trim();
  if (!cleaned || !/^[a-zA-Z][a-zA-Z0-9_-]*$/u.test(cleaned)) {
    throw new Error(`Invalid resource name "${rawResource}". Use letters, numbers, "-" or "_".`);
  }

  const scope = parseScaffoldScope(scopeInput);
  const pluralForm = pluralize.plural(cleaned);
  const singularForm = pluralize.singular(cleaned);
  const pluralKebab = kebabCase(pluralForm);
  const pluralCamel = camelCase(pluralForm);
  const singularPascal = pascalCase(singularForm);
  const isAdmin = scope === 'admin';

  return {
    raw: cleaned,
    scope,
    pluralKebab,
    singularKebab: kebabCase(singularForm),
    pluralCamel,
    singularCamel: camelCase(singularForm),
    pluralPascal: pascalCase(pluralForm),
    singularPascal,
    pluralConstant: constantCase(pluralForm),
    tableSnake: snakeCase(pluralForm),
    tableExport: pluralCamel,
    modelName: `${singularPascal}Row`,
    routeName: isAdmin ? `admin-${pluralKebab}-routes` : `${pluralKebab}-routes`,
    mountPath: isAdmin ? `/v1/admin/${pluralKebab}` : `/v1/${pluralKebab}`,
    authMacro: isAdmin ? 'requireAdmin: true' : 'requireAuth: true',
    label: customLabel?.trim() || pascalCase(pluralForm),
  };
}
