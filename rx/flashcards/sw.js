"use strict";

/*
 * PTCB Flashcards Service Worker
 * Scope: ./ (/rx/flashcards/, derived dynamically from self.registration.scope)
 *
 * Cache isolation contract:
 *   - ptcb-flashcards-* : the flashcards reference and its PWA assets only.
 *   - Prunes ONLY other ptcb-flashcards-* caches, on activate; never touches sibling apps (such as the Study
 *     Library) or unrelated caches.
 *
 * Incremental, verified precaching (Phase 11 stage 6; canonical architecture assessment 5.4):
 *   - PRECACHE is the generated table of [path, sha256] for every precached file. CACHE_VERSION is the sha256 over
 *     those files and this template, so any change to either gives a new cache name: a new worker never installs
 *     into, verifies against or deletes the cache of the active worker.
 *   - An install writes only its own two caches, CACHE_NAME + "-staging" and CACHE_NAME. A file whose expected
 *     bytes are already in a COMPLETE ptcb-flashcards-* cache (one with a valid completion marker) is copied from
 *     it after hashing the actual cached body; every other file is fetched with cache: "reload" and hashed. The
 *     destination is read back and hashed again before the completion marker is written. Any failure deletes both
 *     caches of this install and rejects, so the active worker and its cache are untouched.
 *   - A cache without a valid marker (an install the browser terminated) is never copied from, served or reported
 *     as offline-ready; the next install of the same version deletes it first. The fetch handler checks the marker
 *     of its own cache on every request: without one, a request goes to the network (503 when offline).
 */

var CACHE_PREFIX = "ptcb-flashcards-";
var CACHE_VERSION = "69fcfed567ec";
var CACHE_NAME = "ptcb-flashcards-69fcfed567ec";
var STAGING_NAME = CACHE_NAME + "-staging";
/* Reserved key of the completion marker: inside the scope, never a precached path. */
var MARKER_PATH = "__ptcb-cache-complete__";
var FETCH_CONCURRENCY = 6;

/* Precached files and their sha256 (index.html is stored once and served for both "./" and "index.html"). */
var PRECACHE = [
  ["about/install-android-dark.png", "a720a272a09fc97bae0e9f3e5322c35f3d80b67391f8c978206e046df4577853"],
  ["about/install-android-light.png", "39b82802900c1534f5ddfe1ba35c4151a951c6bc687397fd6dc76d601287e911"],
  ["about/install-ios-dark.png", "07f8d56675bb8893f15d472490028917c40915c635e033380d6a8a47f2c0a25b"],
  ["about/install-ios-light.png", "14d9c895ec71b33099624697c4a843c967e37b94d1a254d2859c233e67798e93"],
  ["about/update-notice-dark.png", "753890e168644a0e9f63597c18b92b8b803c8c72635a56676e32aae60c79d964"],
  ["about/update-notice-light.png", "d8f271eb455b5ed972a6ab533c5ae3f8df2cf20399723eb2f9404b92ef9a007b"],
  ["icons/apple-touch-icon.png", "31d9b8c2838f2134841346c2775dee213aa9757c84be1979cd575c7dd535aeca"],
  ["icons/icon-192.png", "87718b684449608ba6f517266f7819a35b4e80b30251b7af4514b790ab47cf0d"],
  ["icons/icon-512.png", "509ab3069b3bf0959e06b1e0b50a28148a33b3000e633c2181d558d001188131"],
  ["icons/icon-maskable-512.png", "246c41e26bf4d1a2a391488426323b1fd9dc61a90ed146c652018765c20e690d"],
  ["icons/icon.svg", "caf2a5acac4780d9562cb3165286744c0e36e78b36d94462bf024da561035f71"],
  ["img/001a06.png", "375871e227242ceb70b5d9d44f6151e2b1f9e75898002c706a8602e3e8561ce3"],
  ["img/041bb7.png", "23fadec2433325d732816e4e39eda7559a1443219077cf4b95c938a30860c8f4"],
  ["img/0434c1.png", "dbadd4ddbac2fb7324152ea468af0344339d4766dfcfeabefa74b1a28783d1da"],
  ["img/06ebd7.png", "47a094486eb78c6207f207ef4d5fdf4ec220e36ec225daa9f670078b11e4b4cd"],
  ["img/072213.png", "e0a2176803d6c49cf5b8b85c4bbddefe403dbb83d7ed2f4f4eff6c809b360ada"],
  ["img/073c4e.png", "049ade420fe85edef0a1d15d50727cd7af77f4bfb3e476e51b50417a4393711d"],
  ["img/07cc66.png", "46ede4f7247dac04384880ddc8eb36958073f8d579402de4fb50299aa62664d6"],
  ["img/07ccc1.png", "e03fce26b834e99a695867ae1ba9e8cbb71d96a25c50c5d903d45492c8682c2f"],
  ["img/0ea0fa.png", "13c44aa0ec79d726626098f8576d40f23079863c7fc4a3552d4cc97967567731"],
  ["img/107bc4.png", "27bb7ccbd783bbd28def3442c7d813781ca5c3289d9c7010bbf4637e1b5dc735"],
  ["img/118722.png", "0024eeaeba38e0581f2185babee2e284b868c15e26075432a088820625574dcf"],
  ["img/13b42d.png", "00be8993bc5271ef1e47b16a4023adba89474a873e593682c2f381b393282302"],
  ["img/190351.png", "edb5e592c5aeafe6f3791f8db90b3355d8d111abdd45e401ef61e1b4a50cc3d5"],
  ["img/1ae33b.png", "0bbd1016aa66bf920865c7218e1af021c854df4197ca07cdbbbae672daf7444c"],
  ["img/1ae4e3.png", "8e7fd722a5f6203c224f97f65e05657df079d4e31d6779001ea3075e2d1bb5a5"],
  ["img/1c4c69.png", "5bba25d8675731ffc188b61baa60d8ba0f656a83c847a70c5e1cdd67159c9b2a"],
  ["img/1cdc30.png", "76dc0a7cfffdd84650f3d464820f5ad01bffdbe336d5241b7e017db04ee2226a"],
  ["img/1d4348.png", "8d58abf81081e9d3f3866ed71efb21544674957dbf9fe926c118ac5d9816a5c4"],
  ["img/1f234d.png", "ee544b0b316c4d5163cc08dff3052c8d7e347e1e64885f0357355a828bcc3b4f"],
  ["img/1f6558.png", "dde58ff2192c6da30d15ef83fb66e6bafa981e79af79b93293140cd81d652eec"],
  ["img/1fe1e7.png", "e444c089b043665371640a1ca5498b9885c59846a98029bd4fa3a09ff3b0962d"],
  ["img/22e912.png", "3db0c847bf94dd8494a77a5b0f89020b17727d97c00d2fec83e8f3d06cebd65c"],
  ["img/25b31d.png", "30873cd2526f9cc382c822766a9043d5761a6cdb1b2d74b18607a42f4a9eb386"],
  ["img/26bf5a.png", "eaf5f9d7ad2fd852e9da1fb7bc815259587671f2af1906580569b4c86f9b9af1"],
  ["img/29baa1.png", "950dd7d884d17508fd590eb4aef07e8d7a9baa31ec4c948ac6c5550c6f14d05c"],
  ["img/29dda5.png", "00ab54a83dbce18ad6b888ea2ee90d7066f863b31f04a27ae6f119b3f6bddf87"],
  ["img/2d23a5.png", "69bba8ae97c2cbb790393413f26eda73f2126721336d5c40c8c60035e90218fd"],
  ["img/314c0d.png", "5a38185a2426022dd43d4cc4bce1b4c239c4691516090adb877d3bc7d099a0b6"],
  ["img/31b2a5.png", "27f0d61cca14488779504836f127e4d832dae6795538969ac01a664097328574"],
  ["img/3364d0.png", "2f358d1d8008d79daaca4c57342f89ccaba171ca1f19c88e1911e52ba2a65da2"],
  ["img/3375c8.png", "7686faedd8bab50e24e301e16f81308c6b9db0dee2b8fe41c61ce2ebfd977325"],
  ["img/379df1.png", "47d28b9ebfe01f0f5e25899eebc6ac0a9ebc90742959832b3624b35503456cb5"],
  ["img/37f08b.png", "11a0d384c450385c3bdd7216abbdd6cf71fcbfff099f5f3247141811cba93c75"],
  ["img/3813ef.png", "e2b0dacd9d85369983c272437dd731ff7e4bed4030c6ddc0ca19712d66e30cd1"],
  ["img/38c9d0.png", "a4b3a60b5f536980d43910c0983e4f51c99dcd510d1cd50db53bd8f265b2d25e"],
  ["img/39d235.png", "47da291fa12d4796a0d9d478cfa184a83045d46951490fbad82f2cc774ffcc16"],
  ["img/39f93a.png", "80322d1540ee5fdc87b4aeffb18c9fa939c951cbfc1a84c4d4e6ac8d9199d433"],
  ["img/3ab355.png", "2fc850ea1845457694692190252baa6ba46784b345081f2ab4d9134e17746587"],
  ["img/3af826.png", "11a328ed874bad94fd29575f998df74f27d278029202159c243fc26f1b99c850"],
  ["img/3b1430.png", "8d578086da10a59e0a9bee77734c2405ecbb1881dbd76e740fb870a1f19036a0"],
  ["img/3b7001.png", "0b072b0997ffca796f4ff098f1afe9ab90dc487f59e1c374114652dd3d1f4ceb"],
  ["img/3c278d.png", "9d97eca6fa05b70b3f01a60d879cb59fc3bee5d8ffa620560960cc2b1dd92ef8"],
  ["img/3f067a.png", "d057fa8cc54e84e0f41a9aef1b60c1154f23836ed94cfac4a15072353371196e"],
  ["img/40cd0d.png", "707947e873a6a8ef6cbe29c462822fbfcd3995ec8cf51356b5d40a213dd6cff2"],
  ["img/417440.png", "e0b8e12720000e3e9fb8e0a388f19e0c440784a971e618d4765dd4082f97727b"],
  ["img/41cccd.png", "89c0f46524dab71b4481612e017f0f453d00f07233ca025a75ee804d8b9162f1"],
  ["img/42637d.png", "f66ea507b731a5c10edb11177b2146d10be17d3b942e36953ca762cc0e1310d8"],
  ["img/42920c.png", "eb0d9a3eb60c10482c3e4e84656c925ace663b96f3b3dc50c64152e2c40071db"],
  ["img/438fbc.png", "0adb64184b2fcccbe64e5dc48a3f314e2bdd35d9520b98f9bbf31b49555470cb"],
  ["img/44386a.png", "ca406f8ba0d8fbd94880a865216899a01412f9895b350fb38bdc6a9a3884fbb4"],
  ["img/47003d.png", "598d272def34e27f703c13e917a6f26fa3329650e16d0be6527b6b43afa3e116"],
  ["img/4ebe81.png", "86070e7495e903beae482bc97ac89a25811d99b378ea362d287afd8be89745ca"],
  ["img/4f8a4b.png", "c296c9f79d61bdc2768e3ba999d653baa39e0d9783e1e3918aca91e8aef2d004"],
  ["img/4fd2d0.png", "b2c7479bcf0784ea8cd094cb2705635aebbaf5685729b5c160a101baa6847331"],
  ["img/5106a8.png", "457dd3fd5c50abd20011ba9db5485de897d0e9b1dbbb0d6ee227388d6251e14e"],
  ["img/5272f9.png", "c057f46055b9c7ae608fc56b17d7887647d95d13b2b407b4fb5168671f9f1091"],
  ["img/533d65.png", "9577e6fbe90d9073a79cc1cd6871afafcbbe430774a5cd31fb71780993e9683c"],
  ["img/539fcc.png", "2ad3028edada7b3ce6a4235ce6643f46bc4bb2eb5fd743953ad4ba4eb235727c"],
  ["img/53baea.png", "5fbf94d1b9e8b418b743332cd9b30ef3e23751a639942b3e5a75a6d73ff77bdd"],
  ["img/551418.png", "6524ccd6168689275e06641d7296ae5be1459279426c6502702ece15facc22a5"],
  ["img/559539.png", "ed9797af3585d86e9a7324d0df83e576abfbb194f43f5a24d12c57bf5a78638d"],
  ["img/567e41.png", "e53a4bd1875ffe0f55087e1469292f19dd1004e0b58ff0c4d2be28bb89843c97"],
  ["img/5c0e67.png", "b809639f55e9a0ad6c210b2a0606a4505130dda3407add9d16a327298a8eaaff"],
  ["img/5c29c6.png", "f81a3c2b1910b1da29c9b343e6834d3f0399319d6d66b4338190f52e16c57035"],
  ["img/5cc691.png", "5e23d8926db1982329b7ac0fceb8a621d2f58c530b213097ae8afa7f5444c6c4"],
  ["img/5ec4df.png", "38644e4f852e89be1540e86af40fdb0cb326b5d74e1669e8aa24a69ce031a0c2"],
  ["img/5f6d30.png", "37559473404504ebbd4ad6891edca514d68ba2159a097cf966a9efdce69931f2"],
  ["img/5fbc18.png", "0d07fe87245539a8086850dec3cf790ca2ff23b8cb02ceb0eecf3d62ecaff111"],
  ["img/605459.png", "2f6a0d1c1a99fee7edc147a8742c3fe2abccc649a9ba2eb360639d69fe3b2165"],
  ["img/6110c0.png", "e2650404637e9e1b46b0f0484e290883e77c067384a4ce3ba5d552340afda006"],
  ["img/646d77.png", "e958cf3ea831e2daf946429c2e2c74c160ad26c1e1bf8cbc8f272a09be419237"],
  ["img/648103.png", "9c88ffb754c7009b3616d73553788b81e8354aa0d4ba22dd6af06bf03fbcc5a5"],
  ["img/648e66.png", "183961a78fe7426e4fa3803b70cdb51f8ecb841b0bdb43dcf0be283f58dc4eda"],
  ["img/65a115.png", "1eb031885c47144dec1742e6ece9b7bf042119a2c0cf7087c78f07e56fb31ae1"],
  ["img/65c55c.png", "f87d10fb37e3a24c42d89b702d7a0f53348468765c88a87e58f54226af6a6002"],
  ["img/69f7d4.png", "601099b7738c0a0c1707fcbf6b2b53835df7d9c85a62239b0a6a9163f0d939d3"],
  ["img/6a66e7.png", "ddfd386898d57e562016b389a910dac0722079153e2116eaafb6b2a3b53a1541"],
  ["img/6aa966.png", "fa0bc11974c1c1105005d2af5526ae181664523f3d88af27733263e53961e285"],
  ["img/6b01b4.png", "129b01eff2b170ab9d7ef9ef803cb6819257c7a84f24f0d884e85cbfecb5e662"],
  ["img/6c517e.png", "df33ce6c8dc4536af51bc22f5cb3a11800b95d4747351f4837e8f1757649e049"],
  ["img/6d1c7b.png", "de15abeb3d322fd58493d1cf451b5083369776f9bbca89041f278463a67ca9fe"],
  ["img/6dc8b2.png", "cde1810b004bef16ea5ed458d108d98b71f320d49aae10cd4c03ce46205a0322"],
  ["img/6efcd8.png", "7570e54f7b62012302b3522446e456a6970ab4a6b72ee7d02a0f29bb9641cdb5"],
  ["img/6fc407.png", "b5ec87d86ea17de48b8e2686eb5d6f04cd1db9ecedff9c358f56b7c513259400"],
  ["img/7006db.png", "b0c3273d980c3f235aba7384f1bba90243acf5cf745296fd9e5e0d68f406d753"],
  ["img/70ba42.png", "d5e8f63c92db5839b741f8bf0e333aaea9016061bffcdfe9700c7e50ce99bd72"],
  ["img/710fdb.png", "a141ad15768770b6c517df6109e0d9411ec8439814241ee878a3498a3955d5bb"],
  ["img/73211f.png", "071df9be1aae4377e9e64ac12b9a3c378d9c3a566bc0578e08faea67517c7c63"],
  ["img/74b88a.png", "8434136a73c2066e2fe6ee5be42f9f689c32b0714942013e8e17e9f3d632eb5c"],
  ["img/77cd0a.png", "5e8634b399ad5affdc9e8d609aa9b9cf29c6ac0c9e42444f648c7a2965633c0e"],
  ["img/783bf2.png", "a248f917857f561658ebac1a467bcd2c774bf845983d226e99c10f5233ec2658"],
  ["img/7a5c41.png", "17d33dfad2a16a1b62fee905aaac43996c518f6334728aef442a9e5b1c4eeaaa"],
  ["img/7aac83.png", "baa10d59bc7683c90792a1f8bf98fda94b6374662b853325858be1a7aa4ed3b3"],
  ["img/7b15aa.png", "ce56ff88b6a6c8d92af881faed1fa12ec0650a3cc07ee6d068f4c4a6019ad5d1"],
  ["img/7ee2d2.png", "ded614661e3d8c197b41824665dc0165abee4403bcccf5979c9513eb05ea6508"],
  ["img/7fdec4.png", "d6a6436ca4fd43c4ab4512b9d7f35daa55efc3f35334b09ceb4506bfe1d5277d"],
  ["img/81b7b1.png", "8ef0187aca8d68ac4cd5e5f6d51c74527d6bcd3db35cc02675fc1cfbf8241ba4"],
  ["img/81db9a.png", "cc8b7bff6e2f7f6cd927c490e4def5b8ee217e53db7dbed4dcf8c5117ad622f0"],
  ["img/8265e5.png", "356defb01fafb9867f44ba88de36f9ec4fedec57baf80aff4d130d7cda107115"],
  ["img/832533.png", "3640b96665b3ac49ce312d77ea84d7925bbaa3d18d7a4d730548437f5b992590"],
  ["img/8af948.png", "f649a8d9219749a65bc11d93bd3a11c3294de4819d0d49188b5da807f29356f7"],
  ["img/8dfe5d.png", "fe6afcd9a654ba220cebfe5b9e51697b4ad9f69acd3352a9f3476ed8d2b89c6b"],
  ["img/8e6566.png", "385f7aac881330f6630d1fac41c399f9b7d9f4d48ff5a5009f42219eb3df933a"],
  ["img/8eb6b4.png", "eafeb3cd6a6b2ab671b444f71aaf128fbd8b0f56246d7816a709abd6605ba312"],
  ["img/8f001a.png", "d34095c96da5afa9bb0891bb7ff19baa883a2440db5b925509a6c728bce507cd"],
  ["img/8f8018.png", "ed9c48f13aefc6606d9ac99ac685d65a35d4173adab9e4ec581c51ff9745a0ee"],
  ["img/9006ea.png", "f1b7fffebf838c82216bb398ae392c9a452ce975e1cf94368300395bb6461cd4"],
  ["img/901d7e.png", "0d41cc0c01d3a6a47acc958a938296fede2ebcc1cee5d3d80d217f1a295124f7"],
  ["img/94c68e.png", "83eb5ccb0193e61d3fab1ec93c27494930471785c40a594f941c4da5e1e87076"],
  ["img/97b91c.png", "145e15ddc5469d652a184794c6fcb7b46e44701b14956746424842c3ef127037"],
  ["img/98ea23.png", "4c550a05c09f8ce2315967d9ca273f89b6292a04f055671cfb2273bd058a6cc7"],
  ["img/99bacb.png", "9bd83338214b8dc68e1d868b571f91b3ceb1d024fa81a7a9750a2c6aba791d82"],
  ["img/9aa08a.png", "082a02fedafeee81aa21bda79a213cf1d0be64614aa0f459d4bbbb3fd062618f"],
  ["img/9b13a8.png", "f550b62b952c95ef92814a3c4d3833f5ffa92ba032f9b6c681f2c798ee5d64ae"],
  ["img/9cd1fc.png", "b4b7ee47ec1bbcfbf7b53091a57cf34b475745095c3c9440e3f74488374722b6"],
  ["img/9e8fd4.png", "939a4f365ceba36690663f59e8e709aedb15f3143589d2263d69983a31c18838"],
  ["img/9fa920.png", "235c4575d2806a7e81a7b920d3d738791ec2f99009bc4f873dc9b20ac1da87e5"],
  ["img/9fe9af.png", "48af9a01923221058aa60e4615abda6251abef13d441ec5d2b671042357c6a23"],
  ["img/a10b77.png", "48dd7cd25a38ae42a099baa4a0182a3fe3899718b4c10844804cdbaee6e93c26"],
  ["img/a36cff.png", "e8efc79b9d109c332b56eb5ac52348e9dab801520fe4ec011bb3413c95941509"],
  ["img/a72030.png", "fc24c1b00134165146a133e5e06964a84c0ef5da2f64a2e020f668d2c00470fb"],
  ["img/a727fe.png", "3e97ab68b4e448d62b168954a56341285eb079da3c4308790f02a009a12fae9b"],
  ["img/a774fa.png", "064ab7d08a284d48f32c6652f96454e8bb0c4c1e5c36189bd5b0fb6a1266d7c5"],
  ["img/a7c15c.png", "3b574cfab8cec129a35b52c8c669dfab0f45dec033c175d8612a7f903791601c"],
  ["img/a8101b.png", "878e959c7a845bdd9adfec0a2975a943a9ad79ec97c025b937944e129dbf85f3"],
  ["img/a94502.png", "47df8e67c53714d28b674c303bb688240738194597ef79682fdcfc49cef6c1d3"],
  ["img/a94c1d.png", "5c7d703d9ea8441bb76dd46240a69646b6a086a2ee16a51d2dd34be7c07ae3c1"],
  ["img/acadc7.png", "fc75eb073d273d1c536f2f5337a1b15cb8685dcbd076bca8c3b98e3b2218d747"],
  ["img/ad243d.png", "858c8e03bf074bb2a3533148d89d22d8ee15c1b02e5574d5cd94fa8cfc6d64c3"],
  ["img/afc6cb.png", "0e176d7b562a497b6e06eb755dc51712a35fb98cf21bad871b895361f11a3c43"],
  ["img/b110c3.png", "d7c358ca4db0928411cb1df6f105f21f95c281401ab48dbb39f3de3009e7687a"],
  ["img/b47932.png", "ec642de00fe81dcd13cf9a5b08e5ca908dea34243074a8432088939431f6f851"],
  ["img/b8f7c7.png", "ccef2c5a1a04a9d6f6b4484ebaed5e7e451cd9a84ad02c9300be152d50a58405"],
  ["img/bce08d.png", "4a066f8d11773fd81576b973f72714aec2919e537ac4b5be3d3d7e14f637e215"],
  ["img/c1223b.png", "b6d97c9c677a54d8a63bc15b117d3210403c01d222894eae61cb8269dbd27c57"],
  ["img/c16a5a.png", "298ee09e70b95416e979851b0389e2bb6362c23fd00af7d53a9db0c85e61bc2b"],
  ["img/c2b6e7.png", "f9f18ad701d5c23f4d04a6c03c30ee09724d00bcab156f180c1a0d0923b11a70"],
  ["img/c5d1d5.png", "f7f89129a58722ccb731c09120d18a4f133c8a7b3e61d97d95ec12f56a4e92b6"],
  ["img/c62275.png", "ebc3287d7fa1e0e03cc665e301ec6b2450b0d53ae503c395e61ddde055c6e488"],
  ["img/c7e80a.png", "7427ef7196e2e1a207f7088e27dc199939135bff2a04bca87334c1c2c7ef3f43"],
  ["img/c8dcb9.png", "5cfedcd7558dc8d2feb0aa2ff0b20034006bbc87e844887ff8b17928626e57ad"],
  ["img/c99606.png", "5b885eaf578b8dbe004c0bdd9d40ddc6f83a3a5c8b3225aae752b87431c32958"],
  ["img/cc9c27.png", "d32ae9d70fda6f175af5749e420d476513132e771d518530acf778fe0ca2fb49"],
  ["img/cd4995.png", "7e955fcce903c0a02edfb836a20899edfb270bc8a240d2ccbf90179516f04140"],
  ["img/cdd1a8.png", "4a1cb5a890fb8576f6c199ec64a904c3f373cbaeda25e9626d7770c6f502306c"],
  ["img/ce072b.png", "e2e9ae71f878f5cc14ae901d5aab8ac88ec3f2b1faa676a62d5384acdeb992c8"],
  ["img/cf6e86.png", "4ea68bf6faebdc1f8eed686261ecf1e9d37b887a546bb3f04114a4a845eb49d3"],
  ["img/cf95fc.png", "b79ea0264c07eaa41bee43a399ffbd28e0d48daf69ac85ebfc49ce9bfa101432"],
  ["img/d14880.png", "7125517fe28e1ed60beb6ac415e4f1ab4f4184efb39e5fa2efa014a5bb02c9c1"],
  ["img/d284f2.png", "a8224a83a94d3aa73089c648b87b72b2604e54c67d7c1fb1d02ac24a92cc7e0a"],
  ["img/d28704.png", "f9437d9a6eb54615876e4df1323bd551bbb35bfe9dd1d63595fbb3d4aee9cfe5"],
  ["img/d2a065.png", "9867998205cefa37fc7c798f04bd3e0182a8b0f2812b53cd85f3f3817a8d1114"],
  ["img/d3527a.png", "2d40c05f20dc6dbf5c91044d53afd6e5a387f67e8e0e26c373a7a81d224c58e9"],
  ["img/d3b3bd.png", "79c3445330a35d0298a83f2c1fe586025ad4a878862d9105bba137cebf395683"],
  ["img/d8f9ed.png", "d17d905c98f172feb57473a981bff5c32865db9cbafa25dffe6691d2b7f56b16"],
  ["img/d8fd2b.png", "d970408a58b4fe194b36df03b7f7c6efe19578be0152ead6f7114893554a89ea"],
  ["img/d9ea98.png", "f00a6c5c9889f8a7330f68035bea4917a76816e7e40510aeaafc2eb43963fc18"],
  ["img/d9f02c.png", "a7efd38c86ee214bdf70994d55400fa9b9f91da647fe11cd1fe1e98369aeee27"],
  ["img/db5cfc.png", "2ba3c26c5061f4f123c831f2ae9240b97c3a32c7bcd4d5a0d4d85acafd6392a6"],
  ["img/dc6da7.png", "53885da5bd28e69599bc3ae4df19765113a803037c2acdfeef2c98408b5b7d70"],
  ["img/dcabfa.png", "db0640c3a26aad62e85d9d722eebe0cefa7b613c37ebb6d05e5529952e691f00"],
  ["img/de4321.png", "d74a19548a654b5dbf600e9eab24ab5a4a35e423a052cf77a770c54060ca9aa8"],
  ["img/dec4e6.png", "aa8ad424007ca09e9e9da2268ee38e393c00779edfab00a6c6671b1118e88f06"],
  ["img/dfabc2.png", "769204e876b026ed51db8c3b6a29809561f9a8d88ae8f2456d54782b8d04aeff"],
  ["img/e46e09.png", "ce141c452eef86b5720d78deb94dfabd5c7cbac9dd7aba2f151e3e625d04f127"],
  ["img/e70eec.png", "49912aba4c725edbd215629e878fac0b19ea7c22321bacdf631327aec0ef9cbe"],
  ["img/e88afc.png", "031341adba78e8da3d09305b57bed87a8215aa3670b1b0fb9e67a11ad4ac9d27"],
  ["img/e9d401.png", "bb119a4035deabdf5fd9617cfad7239a899de167a394ea278cfda5127dda32e8"],
  ["img/ebb1fe.png", "a9675978463fc902f9d387f405f3532bb0882ddc0f870fcad9910eabaf2376bb"],
  ["img/ed6794.png", "a9c47264dffa0f1e47fee0b4e333947de831b227951df5a37ebcd2f2d5d864dd"],
  ["img/eef40b.png", "bf24ebfcdfa313cc5232f6e52035a796ca94ab49cc43c2dc35fdbb76dd45271d"],
  ["img/ef00e4.png", "790dbbd5359d9ef3628eb3c11971075ad451beb8f2ab7ca064c7d06505ce4ae2"],
  ["img/efb985.png", "7115e23a6ac79c37f2ff27a74f09f6c44340d8a558754810351a029cfc6d96e7"],
  ["img/f04d95.png", "7f5d517183d2217e7e6cd6f343b0858d7f71da5f43e39260d7b49c533fb8d2fb"],
  ["img/f28574.png", "ecc8e2e2acedc2f09e99aa537b1eb34192c16fc68c5461167d882b74f4dcabbe"],
  ["img/f34296.png", "76140faa3d63c64a86dbb0ddf6edd1af68b445f284ce31a303865ee1e7741a19"],
  ["img/f595b6.png", "a11051c2deef49a3a617254ceba9253a9c6ccbc3dd6710e0e8fe339810e50577"],
  ["img/f5bdb6.png", "2f11a6ac242f6b12d9ea122faa4910f1fdb3af1c2b2ec01680357b2d1fe3ba00"],
  ["img/f5e8b9.png", "4f05e75faa194c59b9034438314bff3a8eef7201aeef7bb5b111b5cfa02a6efe"],
  ["img/f69439.png", "1e77cf529d5acdef68682f260b8269497a30249b7b50d2848ec9af5b02d16485"],
  ["img/f6e5ad.png", "7b55630c03bf60adae143a30760d37477e370e046ddbc852166a69c118f7c7da"],
  ["img/f7bc36.png", "dc8d238568aa2853ebcfacaa0ac99ccc8b5197e57c2922fff9519e2e6548b4ba"],
  ["img/fb4b0e.png", "612761e72ef4a35bb302f6e1e2c241b0d5d8209cdcae675b79018b8d92803fd2"],
  ["img/fbd5d8.png", "e5abf8435505666a2346dce0c64944e4812c429f2616fef135ca8385fc7d285d"],
  ["img/fc5ab7.png", "a49fe9cbea3370b4b277cd2b136a4e20a8f1890a8a714ce7eec941af409643ba"],
  ["img/fd4afc.png", "e20860d639f9dd794820e5964cf8e4c24a3368939f806410eb3235bb03c3b768"],
  ["img/fe0d9a.png", "dd4d08aa2c9f1ca9ee2f5399124936d2140ae985b28fe48a278402ff387cebc2"],
  ["img/fe57ba.png", "621e535749209f09c7c00700d6535d96603a5953104a69df1c153d877fcd7b4e"],
  ["index.html", "e1ee5a671fd5157e2cade9889314d4e4358c76144656178c4bccb302e67b4694"],
  ["manifest.webmanifest", "d3549a58b4fb69520c8e97ff05f8011d40554a056789a026d80f77bf38d04b42"],
  ["pwa.css", "fe38d101d9edad0f986a180d103f40198ff2f9370a84ab067a2be8b5258fd28c"],
  ["pwa.js", "3cdd935c713c742fb6d9289755bb6fad075ae33fb66045381544dab8c0bc11f5"]
];

var PRECACHE_PATHS = PRECACHE.map(function (e) { return e[0]; });
var DIGESTS = new Map(PRECACHE);
var ASSET_SET = new Set([""].concat(PRECACHE_PATHS));

function scopeBase() {
  return new URL(self.registration.scope);
}

function hex(buffer) {
  var bytes = new Uint8Array(buffer);
  var out = "";
  for (var i = 0; i < bytes.length; i++) {
    out += (bytes[i] < 16 ? "0" : "") + bytes[i].toString(16);
  }
  return out;
}

async function sha256(buffer) {
  return hex(await crypto.subtle.digest("SHA-256", buffer));
}

/* A stored response is rebuilt from verified bytes: status 200 and the content type only. */
function storedResponse(buffer, contentType) {
  return new Response(buffer, {
    status: 200,
    headers: { "Content-Type": contentType || "application/octet-stream" }
  });
}

/* The marker of a cache, if it is valid: it names that cache's own version and carries a digest table. */
async function readMarker(cache, name, base) {
  var res = await cache.match(new URL(MARKER_PATH, base).href);
  if (!res) { return null; }
  try {
    var m = await res.json();
    if (!m || typeof m.version !== "string" || name !== CACHE_PREFIX + m.version || !Array.isArray(m.precache)) {
      return null;
    }
    return m;
  } catch (err) {
    return null;
  }
}

/* The complete ptcb-flashcards-* caches other than this install's own: the only copy sources. */
async function completeSources(base) {
  var names = await caches.keys();
  var out = [];
  for (var i = 0; i < names.length; i++) {
    var name = names[i];
    if (name.indexOf(CACHE_PREFIX) !== 0 || name === CACHE_NAME || name === STAGING_NAME) { continue; }
    var cache = await caches.open(name);
    if (await readMarker(cache, name, base)) {
      out.push(cache);
    }
  }
  return out;
}

/* Step 2: the verified bytes of `rel` from a complete cache, or null. A recorded digest is never trusted: the
   actual cached body is hashed. */
async function copyVerified(sources, rel, base) {
  var url = new URL(rel, base).href;
  var want = DIGESTS.get(rel);
  for (var i = 0; i < sources.length; i++) {
    var res = await sources[i].match(url);
    if (!res) { continue; }
    var buf = await res.arrayBuffer();
    if (await sha256(buf) === want) {
      return { buffer: buf, type: res.headers.get("Content-Type") };
    }
  }
  return null;
}

/* Step 3: fetch `rel` from the network, bypassing the HTTP cache, and verify its bytes. */
async function fetchVerified(rel, base) {
  var res = await fetch(new Request(new URL(rel, base).href, { cache: "reload" }));
  if (!res.ok) {
    throw new Error("precache " + rel + ": HTTP " + res.status);
  }
  var buf = await res.arrayBuffer();
  var got = await sha256(buf);
  if (got !== DIGESTS.get(rel)) {
    throw new Error("precache " + rel + ": sha256 " + got + " differs from the expected " + DIGESTS.get(rel));
  }
  return { buffer: buf, type: res.headers.get("Content-Type") };
}

async function runPool(items, limit, fn) {
  var next = 0;
  async function worker() {
    while (next < items.length) {
      var item = items[next++];
      await fn(item);
    }
  }
  var workers = [];
  for (var i = 0; i < Math.min(limit, items.length); i++) {
    workers.push(worker());
  }
  await Promise.all(workers);
}

async function install() {
  var base = scopeBase();
  /* 1. Start clean: a previous install of this same version may have been terminated by the browser. */
  await caches.delete(STAGING_NAME);
  if (await caches.has(CACHE_NAME)) {
    if (!(await readMarker(await caches.open(CACHE_NAME), CACHE_NAME, base))) {
      await caches.delete(CACHE_NAME);
    }
  }
  try {
    var sources = await completeSources(base);
    var staging = await caches.open(STAGING_NAME);
    var copied = [];
    var fetched = [];
    var missing = [];
    /* 2. and 4. Copy verified entries into staging. */
    for (var i = 0; i < PRECACHE_PATHS.length; i++) {
      var rel = PRECACHE_PATHS[i];
      var hit = await copyVerified(sources, rel, base);
      if (hit) {
        await staging.put(new URL(rel, base).href, storedResponse(hit.buffer, hit.type));
        copied.push(rel);
      } else {
        missing.push(rel);
      }
    }
    /* 3. and 4. Fetch and verify the rest into staging. */
    await runPool(missing, FETCH_CONCURRENCY, async function (rel) {
      var got = await fetchVerified(rel, base);
      await staging.put(new URL(rel, base).href, storedResponse(got.buffer, got.type));
      fetched.push(rel);
    });
    /* 5. Promote staging into the destination. */
    var dest = await caches.open(CACHE_NAME);
    for (var j = 0; j < PRECACHE_PATHS.length; j++) {
      var url = new URL(PRECACHE_PATHS[j], base).href;
      var res = await staging.match(url);
      if (!res) {
        throw new Error("precache " + PRECACHE_PATHS[j] + ": missing from staging");
      }
      await dest.put(url, storedResponse(await res.arrayBuffer(), res.headers.get("Content-Type")));
    }
    /* 6. Verify the destination: read back and hash every stored body. */
    for (var k = 0; k < PRECACHE_PATHS.length; k++) {
      var back = await dest.match(new URL(PRECACHE_PATHS[k], base).href);
      if (!back || await sha256(await back.arrayBuffer()) !== DIGESTS.get(PRECACHE_PATHS[k])) {
        throw new Error("precache " + PRECACHE_PATHS[k] + ": verification of the stored copy failed");
      }
    }
    /* 7. Mark complete, then drop staging. */
    fetched.sort();
    var marker = { version: CACHE_VERSION, precache: PRECACHE, copied: copied, fetched: fetched };
    await dest.put(new URL(MARKER_PATH, base).href, new Response(JSON.stringify(marker), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    }));
    await caches.delete(STAGING_NAME);
  } catch (err) {
    /* 8. On failure remove only this install's own caches and reject: the active worker is untouched. */
    await caches.delete(STAGING_NAME);
    await caches.delete(CACHE_NAME);
    throw err;
  }
}

self.addEventListener("install", function (event) {
  event.waitUntil(install().then(function () {
    return self.skipWaiting();
  }));
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.map(function (name) {
          if (name.indexOf(CACHE_PREFIX) === 0 && name !== CACHE_NAME) {
            return caches.delete(name);
          }
          return Promise.resolve(false);
        })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

/* The page asks which cache this worker serves, so that it reports offline readiness from that cache only. */
self.addEventListener("message", function (event) {
  if (event.data && event.data.type === "ptcb-cache-name" && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ cacheName: CACHE_NAME, marker: MARKER_PATH });
  }
});

function offlineResponse() {
  return new Response("Offline", {
    status: 503,
    statusText: "Service Unavailable",
    headers: { "Content-Type": "text/plain; charset=utf-8" }
  });
}

/* This worker's own cache, only while it carries a valid completion marker; null otherwise (never created here). */
async function servingCache(baseUrl) {
  if (!(await caches.has(CACHE_NAME))) { return null; }
  var cache = await caches.open(CACHE_NAME);
  return (await readMarker(cache, CACHE_NAME, baseUrl)) ? cache : null;
}

async function handleAssetRequest(request, relPath, baseUrl) {
  var cacheKey = (relPath === "" || relPath === "index.html") ? "index.html" : relPath;
  var canonical = new URL(cacheKey, baseUrl).href;
  var cache = await servingCache(baseUrl);
  if (cache) {
    var cached = await cache.match(canonical);
    if (cached) {
      return cached;
    }
  }
  /* A miss, or a cache without a valid marker, is served from the network but never written: the cache holds only
     verified bytes. */
  try {
    return await fetch(request);
  } catch (err) {
    return offlineResponse();
  }
}

/* A photo that is not a precached file of this version (for example that of a specimen removed in a newer version,
   requested by a page still showing the older one): network only, 503 when offline, never cached. */
async function handleOtherImage(request) {
  try {
    return await fetch(request);
  } catch (err) {
    return offlineResponse();
  }
}

self.addEventListener("fetch", function (event) {
  if (event.request.method !== "GET") {
    return;
  }

  var baseUrl = scopeBase();
  var reqUrl;
  try {
    reqUrl = new URL(event.request.url);
  } catch (err) {
    return;
  }

  if (reqUrl.origin !== baseUrl.origin || reqUrl.pathname.indexOf(baseUrl.pathname) !== 0) {
    return;
  }

  var relPath = reqUrl.pathname.slice(baseUrl.pathname.length);
  if (ASSET_SET.has(relPath)) {
    event.respondWith(handleAssetRequest(event.request, relPath, baseUrl));
  } else if (relPath.indexOf("img/") === 0) {
    event.respondWith(handleOtherImage(event.request));
  }
});
