UUID = lidstream@kevinzhow.com
SYSTEM_SETUP = $(CURDIR)/system/configure-upower
HEADLESS_SETUP = $(CURDIR)/system/configure-logind
SUNSHINE_SETUP = $(CURDIR)/user/configure-sunshine
HELPER_RELOAD = $(CURDIR)/user/reload-lid-helper
DEB_BUILD = $(CURDIR)/packaging/build-deb

# Plain zip instead of `gnome-extensions pack`: same artifact (metadata.json
# at the zip root), and pack segfaults on some builds (seen on GNOME 50.1)
pack:
	mkdir -p dist
	rm -f dist/$(UUID).shell-extension.zip
	cd extension && zip -qr ../dist/$(UUID).shell-extension.zip extension.js lid-helper.js metadata.json

deb:
	"$(DEB_BUILD)"

test: pack deb test-kde
	"$(CURDIR)/tests/test-system-helper"
	"$(CURDIR)/tests/test-configure-logind"
	"$(CURDIR)/tests/test-deb"

test-kde:
	python3 -B -m unittest discover -s tests -p 'test_kde_lid_state.py' -v

install: pack
	gnome-extensions install --force dist/$(UUID).shell-extension.zip
	"$(HELPER_RELOAD)"

reload-helper:
	"$(HELPER_RELOAD)"

setup-system:
	sudo "$(SYSTEM_SETUP)" install

remove-system:
	sudo "$(SYSTEM_SETUP)" uninstall

system-status:
	@status=0; "$(SYSTEM_SETUP)" status || status=$$?; test $$status -le 1

setup-headless:
	sudo "$(HEADLESS_SETUP)" install

remove-headless:
	sudo "$(HEADLESS_SETUP)" uninstall

headless-status:
	@status=0; "$(HEADLESS_SETUP)" status || status=$$?; test $$status -le 1

setup-sunshine:
	"$(SUNSHINE_SETUP)" install

sunshine-status:
	@status=0; "$(SUNSHINE_SETUP)" status || status=$$?; test $$status -le 1

.PHONY: pack deb test test-kde install reload-helper setup-system remove-system system-status setup-headless remove-headless headless-status setup-sunshine sunshine-status
