_: {
  flake.homeModules.cli =
    { pkgs, ... }:
    {
      programs.bat.enable = true;
      programs.carapace.enable = true;
      programs.cava.enable = true;
      programs.direnv.enable = true;

      home.sessionVariables.AGENT = "opencode";

      home.packages = with pkgs; [
        act
        bitwarden-cli
        curl
        devbox
        fd
        ffmpeg
        gcc
        gnumake
        jq
        pnpm
        python3
        ripgrep
        sqlit-tui
        sshfs
        tldr
        trash-cli
        tree
        tuicr
        wget
        unzip
        xdg-utils
      ];
    };
}
