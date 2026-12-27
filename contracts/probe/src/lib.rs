#![no_std]
use soroban_sdk::{contract, contractimpl, vec, Address, Env, Symbol, Val, Vec};

#[contract]
pub struct Probe;

#[contractimpl]
impl Probe {
    /// Evaluate the release assertions in one execution at a single ledger.
    /// The client simulates this invocation and never submits it.
    pub fn inspect(env: Env, calls: Vec<(Address, Symbol)>) -> (u32, Vec<Val>) {
        assert!(!calls.is_empty() && calls.len() <= 24);
        let mut values = Vec::new(&env);
        for (target, method) in calls {
            let value: Val = env.invoke_contract(&target, &method, vec![&env]);
            values.push_back(value);
        }
        (env.ledger().sequence(), values)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use orbit_sample::ReleaseNode;
    use soroban_sdk::{symbol_short, TryFromVal};

    #[test]
    fn observe_wrong_binding_and_compatible_binding() {
        let env = Env::default();
        let observer = env.register(Probe, ());
        let client = ProbeClient::new(&env, &observer);
        let old = env.register(ReleaseNode, (1u32, Option::<Address>::None));
        let new = env.register(ReleaseNode, (2u32, Option::<Address>::None));
        for dependency in [&old, &new] {
            let router = env.register(ReleaseNode, (2u32, Some(dependency.clone())));
            let (seq, seen) = client.inspect(&vec![
                &env,
                (router.clone(), symbol_short!("upstream")),
                (router, symbol_short!("revision")),
                (dependency.clone(), symbol_short!("revision")),
            ]);
            assert_eq!(seq, env.ledger().sequence());
            let actual = Address::try_from_val(&env, &seen.get(0).unwrap()).unwrap();
            assert_eq!(&actual, dependency);
            assert_eq!(u32::try_from_val(&env, &seen.get(1).unwrap()).unwrap(), 2);
            assert_eq!(
                u32::try_from_val(&env, &seen.get(2).unwrap()).unwrap(),
                if actual == new { 2 } else { 1 }
            );
        }
    }

    #[test]
    #[should_panic]
    fn no_partial_success_when_one_read_fails() {
        let env = Env::default();
        let observer = env.register(Probe, ());
        let a = env.register(ReleaseNode, (1u32, Option::<Address>::None));
        ProbeClient::new(&env, &observer).inspect(&vec![
            &env,
            (a.clone(), symbol_short!("revision")),
            (a, symbol_short!("missing")),
        ]);
    }
}
