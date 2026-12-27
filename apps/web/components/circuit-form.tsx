'use client';
import { useState } from 'react';
import { submitCircuit } from '@/lib/actions';
import { Choices, ContractFields, Field } from './fields';
import { ActionForm } from './form';

const SYSTEMS = [
  ['groth16', 'Groth16 (Circom)'],
  ['ultrahonk', 'UltraHonk (Noir)'],
  ['risc0', 'RISC Zero'],
] as const;

export function CircuitForm({ network, contract }: { network: string | undefined; contract: string | undefined }) {
  const [system, setSystem] = useState('groth16');
  const [paste, setPaste] = useState(false);
  return (
    <>
      <p>
        <button type="button" className="quiet" onClick={() => setPaste(!paste)}>{paste ? 'Fill in the form instead' : 'Paste a vkscope.json instead'}</button>
      </p>
      <ActionForm action={submitCircuit} submit="Submit circuit" key={String(paste)}>
        {paste ? (
          <div className="field">
            <label htmlFor="json">Manifest</label>
            <textarea id="json" name="json" rows={18} className="mono" required maxLength={20000} spellCheck={false} />
          </div>
        ) : (
          <>
            <h2>Contract</h2>
            <ContractFields network={network} contract={contract} />
            <Field name="keyHash" label="Key hash" hint="Only when the contract holds several keys." mono required={false} max={64} />
            <h2>Source</h2>
            <Field name="repository" label="GitHub repository" hint="For example https://github.com/owner/name" type="url" />
            <Field name="commit" label="Commit" hint="The full hash, 40 characters. Branch names can move." mono max={40} />
            <h2>Circuit</h2>
            <fieldset>
              <legend>Proof system</legend>
              <div className="choices">
                {SYSTEMS.map(([v, text]) => (
                  <label key={v}><input type="radio" name="system" value={v} checked={system === v} onChange={() => setSystem(v)} /> {text}</label>
                ))}
              </div>
            </fieldset>
            <Field key={`c-${system}`} name="circuit" label={system === 'groth16' ? 'Main .circom file' : system === 'ultrahonk' ? 'Folder with Nargo.toml' : 'Guest folder'} hint="Path inside the repository." mono max={300} />
            {system === 'groth16' && (
              <>
                <Choices name="curve" legend="Curve" options={[['bn254', 'BN254'], ['bls12-381', 'BLS12-381']]} value="bn254" />
                <Choices name="optimization" legend="Optimisation flag" options={[['', 'None given'], ['O0', '--O0'], ['O1', '--O1'], ['O2', '--O2']]} value="" />
                <p><label><input type="checkbox" name="circomlib" value="1" /> Uses circomlib 2.0.5</label></p>
                <h2>Setup files</h2>
                <p>Without both files the match stays unknown.</p>
                <Field name="provingKeyUrl" label="Final .zkey, URL" type="url" required={false} />
                <Field name="provingKeySha256" label="Final .zkey, SHA-256" mono required={false} max={64} />
                <Field name="ptauUrl" label="Powers of Tau file, URL" type="url" required={false} />
                <Field name="ptauSha256" label="Powers of Tau file, SHA-256" mono required={false} max={64} />
              </>
            )}
            {system === 'risc0' && (
              <>
                <Field name="risc0Version" label="RISC Zero version" hint="For example 3.0.4" max={20} />
                <Field name="imageId" label="Image ID" hint="We record it, but we do not rebuild guest programs." mono max={64} />
              </>
            )}
          </>
        )}
      </ActionForm>
    </>
  );
} // prettier-ignore
