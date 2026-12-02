_: {
  flake.homeModules.cli =
    { pkgs, ... }:
    {
      home.packages = with pkgs; [
        # Bash
        bash-language-server
        shfmt

        # CSS, HTML, JSON
        tailwindcss-language-server
        vscode-langservers-extracted

        # Docker
        docker-compose-language-service
        dockerfile-language-server

        # JavaScript, TypeScript, Vue
        oxfmt
        oxlint
        prettierd
        vtsls
        vue-language-server

        # Lua
        lua-language-server
        luajitPackages.luacheck
        stylua

        # Markdown
        marksman

        # Nix
        nixd
        nixfmt
        nixfmt-tree

        # PHP
        phpantom-lsp

        # XML
        xmlformat

        # YAML
        yaml-language-server
        yamlfmt
      ];

      home.sessionVariables.VUE_TS_PLUGIN_PATH = "${pkgs.vue-language-server}/lib/language-tools/packages/language-server";
    };
}
