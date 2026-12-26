//! Test fixtures that use the same host functions as ZK verifiers, or none, and must not be listed as one.
#![no_std]
use soroban_sdk::{contract, contractimpl, contracttype, Address, Env};
#[cfg(any(feature = "bls-signature", feature = "drand"))]
use soroban_sdk::{Bytes, BytesN};

#[contracttype]
pub enum DataKey {
    Key,
    Balance(Address),
}

#[contract]
pub struct Fixture;

/// e(H(m), pk) = e(sig, g2), with signatures in G1.
#[cfg(any(feature = "bls-signature", feature = "drand"))]
fn signature_ok(env: &Env, message: &Bytes, signature: BytesN<96>, dst: &[u8], g2: BytesN<192>) -> bool {
    use soroban_sdk::{crypto::bls12_381::{Bls12381G1Affine as G1, Bls12381G2Affine as G2}, vec};
    let bls = env.crypto().bls12_381();
    let key: BytesN<192> = env.storage().instance().get(&DataKey::Key).unwrap();
    let hash = bls.hash_to_g1(message, &Bytes::from_slice(env, dst));
    bls.pairing_check(
        vec![env, hash, -G1::from_bytes(signature)],
        vec![env, G2::from_bytes(key), G2::from_bytes(g2)],
    )
}

#[contractimpl]
impl Fixture {
    #[cfg(any(feature = "bls-signature", feature = "drand"))]
    pub fn __constructor(env: Env, key: BytesN<192>) {
        env.storage().instance().set(&DataKey::Key, &key);
    }

    #[cfg(feature = "bls-signature")]
    pub fn verify(env: Env, message: Bytes, signature: BytesN<96>, g2: BytesN<192>) -> bool {
        signature_ok(&env, &message, signature, b"BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_", g2)
    }

    /// drand quicknet: the message is the SHA-256 of the round number.
    #[cfg(feature = "drand")]
    pub fn verify_round(env: Env, round: u64, signature: BytesN<96>, g2: BytesN<192>) -> bool {
        let digest = env.crypto().sha256(&Bytes::from_array(&env, &round.to_be_bytes()));
        signature_ok(&env, &digest.into(), signature, b"BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_", g2)
    }

    #[cfg(feature = "poseidon")]
    pub fn permute(env: Env, a: soroban_sdk::U256, b: soroban_sdk::U256) -> soroban_sdk::Vec<soroban_sdk::U256> {
        use soroban_sdk::{symbol_short, vec, U256};
        let one = U256::from_u32(&env, 1);
        let two = U256::from_u32(&env, 2);
        let rows = vec![&env, vec![&env, two.clone(), one.clone()], vec![&env, one.clone(), two]];
        let mut constants = vec![&env];
        for _ in 0..8 {
            constants.push_back(vec![&env, one.clone(), one.clone()]);
        }
        env.crypto_hazmat().poseidon_permutation(&vec![&env, a, b], symbol_short!("BN254"), 2, 5, 8, 0, &rows, &constants)
    }

    #[cfg(feature = "token")]
    pub fn mint(env: Env, to: Address, amount: i128) {
        let key = DataKey::Balance(to);
        let balance: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        env.storage().persistent().set(&key, &(balance + amount));
    }

    #[cfg(feature = "token")]
    pub fn transfer(env: Env, from: Address, to: Address, amount: i128) {
        from.require_auth();
        assert!(amount > 0);
        for (who, change) in [(from, -amount), (to, amount)] {
            let key = DataKey::Balance(who);
            let balance: i128 = env.storage().persistent().get(&key).unwrap_or(0);
            assert!(balance + change >= 0);
            env.storage().persistent().set(&key, &(balance + change));
        }
    }
}
