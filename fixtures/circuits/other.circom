pragma circom 2.1.6;

// Same shape as multiplier.circom (one public output), but a different statement.
template Other() {
    signal input a;
    signal input b;
    signal output c;
    c <== a * (b + 1);
}
component main = Other();
