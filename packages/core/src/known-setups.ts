// Generated from the published files with readPtau. Do not edit by hand.
// To check: download the file, compare its SHA-256, and read alpha and beta with `vkscope ptau <file>`.
import type { CurveName } from './curves.js';

export interface KnownSetup {
  id: string;
  name: string;
  curve: CurveName;
  source: string;
  sha256: string;
  alpha: string;
  beta: string;
}

export const KNOWN_SETUPS: readonly KnownSetup[] = [
  {
    id: 'hermez-54',
    name: 'Hermez (Perpetual Powers of Tau, 54 contributions and a beacon)',
    curve: 'bn254',
    source: 'https://circom.info/powersOfTau28_hez_final_08.ptau',
    sha256: 'f741f2ddee2875915c24db8aae90d021f51181533f1ee3b58baf64b042e91654',
    alpha: '2d4d9aa7e302d9df41749d5507949d05dbea33fbb16c643b22f599a2be6df2e214bedd503c37ceb061d8ec60209fe345ce89830a19230301f076caff004d1926',
    beta: '0967032fcbf776d1afc985f88877f182d38480a653f2decaa9794cbc3bf3060c0e187847ad4c798374d0d6732bf501847dd68bc0e071241e0213bc7fc13db7ab304cfbd1e08a704a99f5e847d93f8c3caafddec46b7a0d379da69a4d112346a71739c1b1a457a8c7313123d24d2f9192f896b7c63eea05a9d57f06547ad0cec8',
  },
  {
    id: 'ppot-0080',
    name: 'PSE Perpetual Powers of Tau, contribution 80',
    curve: 'bn254',
    source: 'https://pse-trusted-setup-ppot.s3.eu-central-1.amazonaws.com/pot28_0080/ppot_0080_08.ptau',
    sha256: '5c411c13838e8e3ff80b6f87b81a0a92a66d2e64e82dd6af88ffc8ea89a548f6',
    alpha: '245229d9b076b3c0e8a4d70bde8c1cccffa08a9fae7557b165b3b0dbd653e2c7253ec85988dbb84e46e94b5efa3373b47a000b4ac6c86b2d4b798d274a182302',
    beta: '07090a82e8fabbd39299be24705b92cf208ee8b3487f6f2b39ff27978a29a1db2424bcc1f60a5472685fd50705b2809626e170120acaf441e133a2bd5e61d2440ae1135cffdaf227c5dc266740607aa930bc3bd92ddc2b135086d9da2dfd3e2a2b86859fd3d55c9d150fb3f0aeba798826493dd73d357ab0f9fdaced9fc81829',
  },
  {
    id: 'circom-bls12381-0008',
    name: 'circom BLS12-381 ceremony, 8 contributions',
    curve: 'bls12-381',
    source: 'https://circom.info/pot28_bls12381_0008_prepared_08.ptau',
    sha256: '61a45681b97572b44e9e2e3666e9309ca7accd282822cc2e5a9b60e8ecab9927',
    alpha: '109ec626226f44e254c1b87e362f26a9eb114cc100128e7b013c937aefb39130a89a1abbe53a227cb77421ec37453b2418aebb34930de8f02b656b0f7a2c93c24f0768eafce6c4f294a3bfd863b04a2636f3bd7a24930d56e3bda119993b8829',
    beta: '07b095fdd2ff8eb7d1e9eb5666e2a65fc7fec7a75451a0d13e533e6deb2af3c6a803c1a960791b2ddcea17f4a2189dbc1780739aa399f570f5a612d0290d1a0839671a705165d274cfd7cd7069cdfccdfaf3173722e137c2e4f9f01911e1f07712589a18f1d4260c115a3bba51a71fb75de5a5bc0f46b25cfdc2ae4fd608c40938c546670ee0e5ef7eec3203f2b35d3903ba35a1418825cda410716fec1d94dfb474c21120e0e1e2e81048de78ec384000069f4fb335489d698aa22c3290efb8',
  },
];
