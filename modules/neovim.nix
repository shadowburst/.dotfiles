{ ... }:
{
  flake.homeModules.cli =
    {
      config,
      pkgs,
      ...
    }:
    {
      programs.neovim = {
        enable = true;
        sideloadInitLua = true;
        viAlias = true;
        vimAlias = true;
        extraPackages = with pkgs; [
          imagemagick
          lsof
          luajitPackages.luarocks
          tree-sitter
        ];
      };

      programs.zsh.shellAliases."neogit" = "nvim +Neogit";
      programs.nushell.shellAliases."neogit" = "nvim +Neogit";

      xdg.configFile."nvim".source =
        config.lib.file.mkOutOfStoreSymlink "${config.home.homeDirectory}/.dotfiles/config/neovim";

      home.sessionVariables = {
        EDITOR = "nvim";
        MANPAGER = "nvim +Man!";
      };
    };
}
