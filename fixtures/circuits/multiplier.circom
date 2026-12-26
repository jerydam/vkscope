pragma circom 2.1.6;

// Proves knowledge of a and b with a * b = c. Only c is public.
template Multiplier() {
    signal input a;
    signal input b;
    signal output c;
    c <== a * b;
}
component main = Multiplier();
