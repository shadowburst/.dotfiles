{ pkgs }:
pkgs.buildNpmPackage rec {
  pname = "ponytail";
  version = "5.4.0";

  forceEmptyCache = true;

  src = pkgs.fetchFromGitHub {
    owner = "DietrichGebert";
    repo = "ponytail";
    rev = "v${version}";
    hash = "sha256-kNRJM+H0I8UQxFu32lFKUZIgwU7jwZzi5vlVH7XzuAg=";
  };

  npmDepsHash = "sha256-TcUpmjLjAzl/RsVkWOg9XmYrslBkA2gfcDebBkK8rOM=";

  postPatch = ''
    ${pkgs.nodejs}/bin/npm pkg delete devDependencies
    ${pkgs.nodejs}/bin/npm install --package-lock-only --ignore-scripts --legacy-peer-deps
  '';

  npmInstallFlags = [
    "--omit=dev"
    "--legacy-peer-deps"
  ];
  dontNpmBuild = true;
  installPhase = ''
    runHook preInstall
    mkdir -p $out
    cp -r ./* $out/
    runHook postInstall
  '';
}
