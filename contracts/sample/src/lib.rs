#![no_std]
use soroban_sdk::{contract, contractimpl, symbol_short, Address, Env};

#[contract]
pub struct ReleaseNode;

#[contractimpl]
impl ReleaseNode {
    pub fn __constructor(env: Env, revision: u32, upstream: Option<Address>) {
        let store = env.storage().instance();
        store.set(&symbol_short!("version"), &revision);
        if let Some(addr) = upstream {
            store.set(&symbol_short!("link"), &addr);
        }
    }

    pub fn revision(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&symbol_short!("version"))
            .unwrap()
    }

    pub fn upstream(env: Env) -> Option<Address> {
        env.storage().instance().get(&symbol_short!("link"))
    }
}
