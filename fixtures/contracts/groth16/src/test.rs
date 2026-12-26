//! Shows that VKS002 is real, against this fixture only: a key without a phase 2 contribution accepts
//! a proof made without any secret or witness.
extern crate std;
use super::*;
use soroban_sdk::{Bytes, BytesN};
use std::{fs, format, string::String, vec::Vec as StdVec};

#[cfg(not(feature = "bls"))]
const CURVE: &str = "bn254";
#[cfg(feature = "bls")]
const CURVE: &str = "bls12-381";

fn file(name: &str) -> StdVec<u8> {
    let path: String = format!("{}/../../keys/{CURVE}/{name}", env!("CARGO_MANIFEST_DIR"));
    fs::read(path).unwrap()
}
fn g1(b: &[u8], env: &Env) -> G1 {
    G1::from_bytes(BytesN::<G1_LEN>::try_from(Bytes::from_slice(env, b)).unwrap())
}
fn g2(b: &[u8], env: &Env) -> G2 {
    G2::from_bytes(BytesN::<G2_LEN>::try_from(Bytes::from_slice(env, b)).unwrap())
}
fn key(env: &Env, n: u32) -> VerificationKey {
    let b = file(&format!("c{n}.key.bin"));
    let at = G1_LEN + 3 * G2_LEN;
    let mut ic = Vec::new(env);
    for p in b[at..].chunks(G1_LEN) {
        ic.push_back(g1(p, env));
    }
    VerificationKey {
        alpha: g1(&b[..G1_LEN], env),
        beta: g2(&b[G1_LEN..G1_LEN + G2_LEN], env),
        gamma: g2(&b[G1_LEN + G2_LEN..G1_LEN + 2 * G2_LEN], env),
        delta: g2(&b[G1_LEN + 2 * G2_LEN..at], env),
        ic,
    }
}
fn fr(env: &Env, n: u32) -> Fr {
    let mut b = [0u8; 32];
    b[28..].copy_from_slice(&n.to_be_bytes());
    Fr::from_bytes(BytesN::from_array(env, &b))
}
/// A = alpha, B = beta, C = -(ic[0] + x·ic[1]). Uses only the public key.
fn forge(env: &Env, vk: &VerificationKey, x: &Fr) -> Proof {
    #[cfg(not(feature = "bls"))]
    let curve = env.crypto().bn254();
    #[cfg(feature = "bls")]
    let curve = env.crypto().bls12_381();
    let sum = curve.g1_add(&vk.ic.get_unchecked(0), &curve.g1_mul(&vk.ic.get_unchecked(1), x));
    Proof { a: vk.alpha.clone(), b: vk.beta.clone(), c: -sum }
}
fn client(env: &Env) -> VerifierClient<'_> {
    VerifierClient::new(env, &env.register(Verifier, ()))
}

#[test]
fn honest_proof_verifies() {
    let env = Env::default();
    let b = file("c1.proof.bin");
    let proof = Proof {
        a: g1(&b[..G1_LEN], &env),
        b: g2(&b[G1_LEN..G1_LEN + G2_LEN], &env),
        c: g1(&b[G1_LEN + G2_LEN..2 * G1_LEN + G2_LEN], &env),
    };
    let c = client(&env);
    assert!(c.verify(&key(&env, 1), &proof, &vec![&env, fr(&env, 33)]));
    assert!(!c.verify(&key(&env, 1), &proof, &vec![&env, fr(&env, 34)]));
}

#[test]
fn a_key_without_a_contribution_accepts_a_forged_proof() {
    let env = Env::default();
    let vk = key(&env, 0);
    for x in [0u32, 1, 33, 123_456_789] {
        let x = fr(&env, x);
        assert!(client(&env).verify(&vk, &forge(&env, &vk, &x), &vec![&env, x]));
    }
}

#[test]
fn the_same_forgery_fails_after_a_contribution() {
    let env = Env::default();
    for n in [1, 3] {
        let vk = key(&env, n);
        let x = fr(&env, 33);
        assert!(!client(&env).verify(&vk, &forge(&env, &vk, &x), &vec![&env, x]));
    }
}
