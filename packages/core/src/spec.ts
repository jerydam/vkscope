import { xdr } from '@stellar/stellar-sdk';
import type { WasmModule } from './wasm.js';
import { cleanText, concat } from './bytes.js';

export interface SpecFunction {
  name: string;
  inputs: { name: string; type: string }[];
  outputs: string[];
}
export interface ContractSpec {
  functions: SpecFunction[];
  /** Struct name to field names and types. */
  structs: Map<string, { name: string; type: string }[]>;
  unions: Map<string, string[]>;
}

function typeName(t: xdr.ScSpecTypeDef): string {
  switch (t.type) {
    case 'scSpecTypeUdt':
      return cleanText(t.udt.name.toString());
    case 'scSpecTypeVec':
      return `Vec<${typeName(t.vec.elementType)}>`;
    case 'scSpecTypeOption':
      return `Option<${typeName(t.option.valueType)}>`;
    case 'scSpecTypeMap':
      return `Map<${typeName(t.map.keyType)}, ${typeName(t.map.valueType)}>`;
    case 'scSpecTypeResult':
      return `Result<${typeName(t.result.okType)}, ${typeName(t.result.errorType)}>`;
    case 'scSpecTypeTuple':
      return `(${t.tuple.valueTypes.map(typeName).join(', ')})`;
    case 'scSpecTypeBytesN':
      return `BytesN<${t.bytesN.n}>`;
    default:
      return t.type.replace('scSpecType', '');
  }
}

/** Returns null when the section is absent or cannot be decoded. */
export function parseSpec(mod: WasmModule): ContractSpec | null {
  const sections = mod.custom.get('contractspecv0');
  if (!sections) return null;
  const spec: ContractSpec = { functions: [], structs: new Map(), unions: new Map() };
  try {
    for (const e of xdr.decodeStream(xdr.ScSpecEntry, concat(...sections))) {
      if (e.type === 'scSpecEntryFunctionV0') {
        spec.functions.push({
          name: cleanText(e.functionV0.name.toString()),
          inputs: e.functionV0.inputs.map((i) => ({ name: cleanText(i.name.toString()), type: typeName(i.type) })),
          outputs: e.functionV0.outputs.map(typeName),
        });
      } else if (e.type === 'scSpecEntryUdtStructV0') {
        spec.structs.set(
          cleanText(e.udtStructV0.name.toString()),
          e.udtStructV0.fields.map((f) => ({ name: cleanText(f.name.toString()), type: typeName(f.type) })),
        );
      } else if (e.type === 'scSpecEntryUdtUnionV0') {
        spec.unions.set(
          cleanText(e.udtUnionV0.name.toString()),
          e.udtUnionV0.cases.map((c) =>
            cleanText((c.type === 'scSpecUdtUnionCaseVoidV0' ? c.voidCase : c.tupleCase).name.toString()),
          ),
        );
      }
    }
  } catch {
    return null;
  }
  return spec;
}

/** Contract metadata as key and value pairs, in order. Keys may repeat. */
export function parseMeta(mod: WasmModule): [string, string][] {
  const sections = mod.custom.get('contractmetav0');
  if (!sections) return [];
  try {
    return xdr
      .decodeStream(xdr.ScMetaEntry, concat(...sections))
      .map((m) => [cleanText(m.v0.key.toString()), cleanText(m.v0.val.toString())]);
  } catch {
    return [];
  }
}
