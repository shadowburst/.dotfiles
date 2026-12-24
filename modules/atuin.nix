_: {
  flake.homeModules.cli = {
    programs.atuin = {
      enable = true;
      daemon.enable = true;

      settings = {
        auto_sync = false;
        sync.mode = "off";

        search_mode = "fuzzy";
        workspaces = true;
        bind_ctrl_r = true;
        bind_up_arrow = true;
        bind_ai_resume = true;

        threads = {
          enabled = true;
          capture_tools = false;
        };
      };
    };
  };
}
