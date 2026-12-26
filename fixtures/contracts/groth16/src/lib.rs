//! Test fixture: one Groth16 verifier, built with its key in different places. Not for real use.
#![no_std]
#[cfg(not(feature = "bls"))]
use soroban_sdk::crypto::bn254::{Bn254Fr as Fr, Bn254G1Affine as G1, Bn254G2Affine as G2};
#[cfg(feature = "bls")]
use soroban_sdk::crypto::bls12_381::{Bls12381Fr as Fr, Bls12381G1Affine as G1, Bls12381G2Affine as G2};
use soroban_sdk::{contract, contractimpl, contracttype, vec, Env, Vec};
#[cfg(feature = "admin")]
use soroban_sdk::{Address, BytesN};

#[cfg(not(feature = "bls"))]
pub const G1_LEN: usize = 64;
#[cfg(feature = "bls")]
pub const G1_LEN: usize = 96;
pub const G2_LEN: usize = 2 * G1_LEN;

#[derive(Clone)]
#[contracttype]
pub struct VerificationKey {
    pub alpha: G1,
    pub beta: G2,
    pub gamma: G2,
    pub delta: G2,
    pub ic: Vec<G1>,
}

#[derive(Clone)]
#[contracttype]
pub struct Proof {
    pub a: G1,
    pub b: G2,
    pub c: G1,
}

#[contracttype]
pub enum DataKey {
    Admin,
    Vk,
    Circuit(u32),
}

#[contract]
pub struct Verifier;

fn check(env: &Env, vk: &VerificationKey, proof: Proof, inputs: Vec<Fr>) -> bool {
    if inputs.len() + 1 != vk.ic.len() {
        return false;
    }
    #[cfg(not(feature = "bls"))]
    let curve = env.crypto().bn254();
    #[cfg(feature = "bls")]
    let curve = env.crypto().bls12_381();
    let mut x = vk.ic.get_unchecked(0);
    for (s, p) in inputs.iter().zip(vk.ic.iter().skip(1)) {
        x = curve.g1_add(&x, &curve.g1_mul(&p, &s));
    }
    curve.pairing_check(
        vec![env, -proof.a, vk.alpha.clone(), x, proof.c],
        vec![env, proof.b, vk.beta.clone(), vk.gamma.clone(), vk.delta.clone()],
    )
}

#[cfg(feature = "embedded")]
mod constants {
    use super::{G1_LEN, G2_LEN};
    #[cfg(not(feature = "bls"))]
    pub static KEY: &[u8; 4 * G1_LEN + 3 * G2_LEN - G1_LEN] = include_bytes!("../../../keys/bn254/c1.key.bin");
    #[cfg(feature = "bls")]
    pub static KEY: &[u8; 4 * G1_LEN + 3 * G2_LEN - G1_LEN] = include_bytes!("../../../keys/bls12-381/c1.key.bin");
}

#[cfg(feature = "embedded")]
fn embedded(env: &Env) -> VerificationKey {
    use constants::KEY;
    fn part<const N: usize>(at: usize) -> [u8; N] {
        KEY[at..at + N].try_into().unwrap()
    }
    VerificationKey {
        alpha: G1::from_array(env, &part(0)),
        beta: G2::from_array(env, &part(G1_LEN)),
        gamma: G2::from_array(env, &part(G1_LEN + G2_LEN)),
        delta: G2::from_array(env, &part(G1_LEN + 2 * G2_LEN)),
        ic: vec![
            env,
            G1::from_array(env, &part(G1_LEN + 3 * G2_LEN)),
            G1::from_array(env, &part(2 * G1_LEN + 3 * G2_LEN)),
        ],
    }
}

#[contractimpl]
impl Verifier {
    #[cfg(all(feature = "instance", not(feature = "admin")))]
    pub fn __constructor(env: Env, vk: VerificationKey) {
        env.storage().instance().set(&DataKey::Vk, &vk);
    }

    #[cfg(all(feature = "instance", feature = "admin"))]
    pub fn __constructor(env: Env, vk: VerificationKey, admin: Address) {
        env.storage().instance().set(&DataKey::Vk, &vk);
        env.storage().instance().set(&DataKey::Admin, &admin);
    }

    #[cfg(feature = "registry")]
    pub fn __constructor(env: Env, keys: Vec<VerificationKey>) {
        for (i, vk) in keys.iter().enumerate() {
            env.storage().persistent().set(&DataKey::Circuit(i as u32), &vk);
        }
    }

    #[cfg(feature = "admin")]
    pub fn set_vk(env: Env, vk: VerificationKey) {
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        admin.require_auth();
        env.storage().instance().set(&DataKey::Vk, &vk);
    }

    #[cfg(feature = "admin")]
    pub fn upgrade(env: Env, hash: BytesN<32>) {
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        admin.require_auth();
        env.deployer().update_current_contract_wasm(hash);
    }

    #[cfg(feature = "instance")]
    pub fn verify(env: Env, proof: Proof, inputs: Vec<Fr>) -> bool {
        check(&env, &env.storage().instance().get(&DataKey::Vk).unwrap(), proof, inputs)
    }

    #[cfg(feature = "registry")]
    pub fn verify(env: Env, circuit: u32, proof: Proof, inputs: Vec<Fr>) -> bool {
        check(&env, &env.storage().persistent().get(&DataKey::Circuit(circuit)).unwrap(), proof, inputs)
    }

    #[cfg(feature = "embedded")]
    pub fn verify(env: Env, proof: Proof, inputs: Vec<Fr>) -> bool {
        check(&env, &embedded(&env), proof, inputs)
    }

    #[cfg(feature = "argument")]
    pub fn verify(env: Env, vk: VerificationKey, proof: Proof, inputs: Vec<Fr>) -> bool {
        check(&env, &vk, proof, inputs)
    }
}

#[cfg(all(test, feature = "argument"))]
mod test;
