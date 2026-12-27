import type { ReactNode } from 'react';

export const Field = ({ name, label, hint, mono, value, type = 'text', required = true, max = 2000 }: { name: string; label: string; hint?: ReactNode; mono?: boolean; value?: string; type?: string; required?: boolean; max?: number }) => (
  <div className="field">
    <label htmlFor={name}>{label}{!required && <span className="soft"> (optional)</span>}</label>
    {hint && <p className="hint" id={`${name}-hint`}>{hint}</p>}
    <input id={name} name={name} type={type} defaultValue={value} required={required} maxLength={max} className={mono ? 'mono' : undefined} aria-describedby={hint ? `${name}-hint` : undefined} spellCheck={false} autoComplete={type === 'email' ? 'email' : 'off'} />
  </div>
); // prettier-ignore

export const Choices = ({ name, legend, options, value }: { name: string; legend: string; options: [string, string][]; value: string }) => (
  <fieldset>
    <legend>{legend}</legend>
    <div className="choices">
      {options.map(([v, text]) => (
        <label key={v}><input type="radio" name={name} value={v} defaultChecked={v === value} /> {text}</label>
      ))}
    </div>
  </fieldset>
); // prettier-ignore

export const ContractFields = ({ network, contract }: { network: string | undefined; contract: string | undefined }) => (
  <>
    <Choices name="network" legend="Network" options={[['mainnet', 'Mainnet'], ['testnet', 'Testnet']]} value={network === 'testnet' ? 'testnet' : 'mainnet'} />
    <Field name="contract" label="Contract ID" mono max={60} {...(contract ? { value: contract } : {})} />
  </>
); // prettier-ignore

export type Query = Promise<Record<string, string | string[] | undefined>>;
export const single = (v: string | string[] | undefined): string | undefined => (typeof v === 'string' ? v : undefined);
