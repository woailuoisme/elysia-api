import { camelCase, constantCase, kebabCase, pascalCase, snakeCase } from 'es-toolkit';
import pluralize from 'pluralize';

export interface ResourceNames {
  raw: string;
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
  mountPath: string;
  label: string;
}

export function buildResourceNames(rawResource: string, customLabel?: string): ResourceNames {
  const cleaned = rawResource.trim();
  if (!cleaned || !/^[a-zA-Z][a-zA-Z0-9_-]*$/u.test(cleaned)) {
    throw new Error(`Invalid resource name "${rawResource}". Use letters, numbers, "-" or "_".`);
  }

  const pluralForm = pluralize.plural(cleaned);
  const singularForm = pluralize.singular(cleaned);
  const pluralKebab = kebabCase(pluralForm);
  const pluralCamel = camelCase(pluralForm);
  const singularPascal = pascalCase(singularForm);

  return {
    raw: cleaned,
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
    mountPath: `/v1/${pluralKebab}`,
    label: customLabel?.trim() || pascalCase(pluralForm),
  };
}
